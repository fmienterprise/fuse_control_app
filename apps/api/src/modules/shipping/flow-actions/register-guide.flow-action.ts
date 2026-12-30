import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { assignCarrier } from '../infrastructure/shipment-mapper.service';
import { findOrderInWindow, loadPersistedGuideState, persistGuideRecord } from './guide-persistence';
import { assertFlowReversible } from './flow-audit-snapshot';
import { assertNotFraudHeld } from './fraud-hold';
import { isValidShalomPin } from '../../../shared/adapters/shalom/shalom-shipping.adapter';

export interface RegisterGuideInput {
  guideNumber: string;
  securityCode?: string;
  documentUrl?: string;
  /** Courier que el llamador afirma usar; si contradice la del pedido → 400. */
  carrier?: string;
  /** Clave manual de 4 dígitos exigida por Shalom al registrar la guía.
   * Para Olva no existe (entrega a domicilio): siempre null. El operador debe
   * teclearla; si no se provee, el backend responde 400. */
  shalomClave?: string;
}

/** Respuesta de POST /api/shipping/shipments/:orderNumber/register-guide. */
export interface RegisterGuideResult {
  success: boolean;
  carrier?: 'shalom' | 'olva';
  emissionSource?: string;
  guideNumber?: string;
  securityCode?: string;
  /** Clave manual de 4 dígitos exigida por Shalom al registrar la guía.
   * Para Olva no existe (entrega a domicilio): siempre null. El operador debe
   * teclearla; si no se provee, el backend responde 400. */
  shalomClave?: string | null;
  documentUrl?: string;
  persisted?: boolean;
  warning?: string;
  orderNumber?: string;
  error?: string;
}

/**
 * POST /api/shipping/shipments/:orderNumber/register-guide
 *
 * Fallback honesto: cuando la courier no permite emitir por API (p. ej.
 * desafío de CAPTCHA en Shalom o caída del registro Olva), el operador
 * registra la guía — y, SOLO para Shalom, el PIN que le devolvió el portal.
 * Olva es envío a domicilio: NO EXISTE PIN, así que cualquier securityCode
 * que llegue en el body se ignora (nunca se persiste). El courier se resuelve
 * con la regla T19b (la persistida en el pedido → la que pide el request →
 * la modalidad real; conflicto → 400). Queda auditada como
 * GUIDE_REGISTERED_MANUALLY con el usuario de la sesión.
 */
@Injectable()
export class RegisterGuideFlowAction {
  private readonly logger = new Logger(RegisterGuideFlowAction.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogWriter,
  ) {}

  async execute(
    orderNumber: string,
    body: RegisterGuideInput,
    user?: AuthUser,
  ): Promise<RegisterGuideResult> {
    const guideNumber = (body?.guideNumber || '').trim();
    if (!guideNumber) {
      throw new BadRequestException('guideNumber es obligatorio');
    }

    const { order } = await findOrderInWindow(this.prisma, orderNumber);
    // HU-007 CA-5 — guard duro: el registro manual TAMBIÉN es crear una guía
    // sobre un pedido retenido → 400 con el mensaje de negocio.
    await assertNotFraudHeld(this.prisma, order.id);
    // T44 / T37 (hermano) — defensa en backend: un pedido ya despachado
    // (DISPATCHED / DELIVERED_STORE) o con correlativo de despacho BSale (DC01)
    // JAMÁS acepta el registro manual de una guía: 400 honesto ANTES de
    // tocar la persistencia. Misma condición que EmitGuideFlowAction (T37),
    // con la CAS tipada ya compartida por revert/switch — sin lecturas crudas.
    await assertFlowReversible(
      this.prisma,
      order.id,
      `ORDER_ALREADY_DISPATCHED: el pedido ${orderNumber} ya está cerrado para registrar guías ` +
        '(estado final del flujo o con despacho BSale). ' +
        'La guía vigente sigue siendo la válida; para corregir el envío usa el flujo de reversa.',
    );
    // T19b — courier del pedido primero; el pedido en el request solo aplica
    // si coincide (conflicto → 400 dentro de assignCarrier, sin persistir nada).
    // Una sola lectura trae además guía + documento persistidos (prevención
    // DATA LOSS #1731: el PDF courier es irrecoverable, ver arriba).
    const persisted = await loadPersistedGuideState(this.prisma, order.id);
    // Portado de main 91033bf: la modalidad operativa persistida manda sobre
    // la del request (un RT 49/51 cambiado a envío ya no clasifica recojo).
    const effectiveDeliveryMode = persisted.deliveryMode ?? order.delivery_mode ?? null;
    const carrier = assignCarrier(
      {
        ...order,
        shipping_carrier: persisted.carrier,
        delivery_mode: effectiveDeliveryMode,
      },
      body?.carrier,
    );
    if (carrier === 'recojo') {
      throw new BadRequestException(
        `${orderNumber} es recojo en tienda: no lleva guía de courier.`,
      );
    }

    // T24 — PIN EN EL SERVIDOR, SOLO SHALOM: el PIN del portal Shalom tiene
    // forma alfanumérica de 4 (p. ej. «P7H7») y es OBLIGATORIO para Shalom
    // (entrega en agencia). Cualquier forma distinta se rechaza con 400
    // honesto ANTES de tocar la base de datos. Olva = envío a DOMICILIO →
    // NO EXISTE PIN: se ignora por completo cualquier securityCode recibido
    // (nunca se persiste ni se devuelve — cero datos fabricados).
    const securityCode = String(body?.securityCode ?? '').trim();
    if (carrier === 'shalom') {
      if (!securityCode) {
        throw new BadRequestException(
          `El PIN del portal Shalom es obligatorio para registrar la guía de ${orderNumber}: ` +
            'es el código alfanumérico de 4 caracteres (p. ej. P7H7) que devolvió el portal ' +
            'de la courier. Sin ese PIN no se registra la guía de Shalom.',
        );
      }
      if (!/^[A-Za-z0-9]{4}$/.test(securityCode)) {
        throw new BadRequestException(
          `PIN de Shalom inválido: «${securityCode.slice(0, 20)}» no tiene la forma del PIN del ` +
            'portal (alfanumérico de 4 caracteres, p. ej. P7H7). Copia el PIN exacto que devolvió ' +
            'el portal de la courier.',
        );
      }
    }
    // T29 (S25) — CLAVE MANUAL DE 4 DÍGITOS, SOLO SHALOM: la clave que el
    // operador registra manualmente en Shalom es obligatoria al registrar la
    // guía (distinta del código/PIN del portal y nunca derivada del DNI).
    const shalomClave = String(body?.shalomClave ?? '').trim();
    if (carrier === 'shalom') {
      if (!shalomClave) {
        throw new BadRequestException(
          `SHALOM_CLAVE_REQUIRED: la clave de 4 dígitos es obligatoria para registrar la guía de ${orderNumber}. ` +
          'Es la clave que el operador registra manualmente en Shalom (distinta del código de guía). ' +
          'Teclea la clave en el panel antes de confirmar el registro.',
        );
      }
      if (!isValidShalomPin(shalomClave)) {
        throw new BadRequestException(
          `SHALOM_CLAVE_INVALID: la clave «${shalomClave}» no cumple la regla de Shalom ` +
          '(4 dígitos, no todos iguales, no consecutivos, no año 1900-2100).',
        );
      }
    }
    // Lo que se persiste (portado de main 91033bf):
    // - Shalom: PIN alfanumérico de 4 caracteres obligatorio.
    // - Olva Tienda/Agente (`delivery_mode === 'courier_branch'`): clave de recojo de 4 dígitos si se proporciona.
    // - Olva Domicilio: siempre null (no existe PIN en entrega a domicilio).
    const isOlvaAgency =
      carrier === 'olva' &&
      String(effectiveDeliveryMode ?? '').trim().toLowerCase() === 'courier_branch';
    const validOlvaAgencyPin = isOlvaAgency && /^\d{4}$/.test(securityCode) ? securityCode : null;
    const persistedSecurityCode =
      carrier === 'shalom' ? securityCode : validOlvaAgencyPin;

    // Prevención de pérdida de datos (#1731): el documento courier guardado
    // NUNCA se borra sin sustituto — no hay endpoint para volver a pedirlo.
    // Se conserva cuando la guía persistida es la MISMA que se registra, o
    // cuando no hay guía persistida (estado oculto: el PDF sigue siendo el de
    // la última emisión). Con una guía DISTINTA el PDF viejo ya no corresponde
    // y se limpia (nunca se sirve el documento de otra guía).
    const requestedDocumentUrl = body?.documentUrl?.trim() || null;
    const keepPersistedDocument =
      !requestedDocumentUrl &&
      Boolean(persisted.documentUrl) &&
      (!persisted.guideNumber || persisted.guideNumber === guideNumber);
    const documentUrl =
      requestedDocumentUrl ?? (keepPersistedDocument ? persisted.documentUrl : null);
    if (keepPersistedDocument) {
      this.logger.warn(
        `[${carrier.toUpperCase()}] ${orderNumber}: registro manual de ${guideNumber} sin documento nuevo — ` +
          'se conserva el documento courier persistido (irrecoverable).',
      );
    }

    let saved: Awaited<ReturnType<typeof persistGuideRecord>> = null;
    let persistedOk = true;
    let persistWarning: string | undefined;
    try {
      saved = await persistGuideRecord(this.prisma, {
        orderId: order.id,
        carrier,
        guideNumber,
        securityCode: persistedSecurityCode,
        shalomClave: carrier === 'shalom' ? shalomClave : null,
        documentUrl,
        source: 'manual_operator',
      });
    } catch (err: any) {
      persistedOk = false;
      persistWarning = `GUIDE_NOT_PERSISTED: ${err.message}`;
      this.logger.error(
        `[${carrier.toUpperCase()}] Guía ${guideNumber} registrada pero no persistida para ${orderNumber}: ${err.message}`,
      );
    }

    await this.audit.write({
      userId: user?.id ?? null,
      actorRole: user?.role || 'UNKNOWN',
      actionCode: 'GUIDE_REGISTERED_MANUALLY',
      targetRef: order.id,
      payloadDiff: {
        orderNumber,
        carrier,
        guideNumber,
        documentUrl: body?.documentUrl || null,
        // true cuando el registro manual CONSERVÓ el PDF courier persistido
        // (irrecoverable) en lugar de pisarlo con null.
        documentUrlKept: keepPersistedDocument,
      },
    });

    this.logger.log(
      `[${carrier.toUpperCase()}] Guía ${guideNumber} registrada manualmente para ${orderNumber} por ${user?.email || 'desconocido'}`,
    );

    return {
      success: true,
      carrier,
      emissionSource: saved?.shipping_emission_source || 'manual_operator',
      guideNumber: saved?.shipping_guide_number ?? guideNumber,
      // Shalom siempre devuelve PIN; Olva solo cuando es Tienda/Agente con PIN válido de 4 dígitos.
      securityCode:
        carrier === 'shalom'
          ? (saved?.shipping_security_code ?? securityCode ?? undefined)
          : isOlvaAgency
            ? (saved?.shipping_security_code ?? validOlvaAgencyPin ?? undefined)
            : undefined,
      shalomClave:
        carrier === 'shalom'
          ? (saved?.shipping_shalom_clave ?? shalomClave ?? undefined)
          : undefined,
      documentUrl: saved?.shipping_document_url ?? body?.documentUrl ?? undefined,
      persisted: persistedOk,
      ...(persistWarning ? { warning: persistWarning } : {}),
      orderNumber,
    };
  }
}
