import { Logger } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { IErpPort } from '../../../shared/ports/erp.port';

export interface ReflectionOutcome {
  /** 'ok' = el comentario quedó en BSale · 'pending' = quiso reflejar y no pudo */
  reflection: 'ok' | 'pending';
  /** Texto del comentario (el intentado, sea cual sea el resultado) */
  bsaleComment: string;
}

const logger = new Logger('BsaleReflection');

/**
 * HU-011 — Reflejo NO FATAL de un evento de flujo hacia el documento BSale.
 *
 * Formatos oficiales (analisis/flujos-envios-recojos-tarifas.md §3 y §8):
 *   ENTREGADO <fecha> — Guía <número|sin guía>
 *   DESPACHADO <fecha> — Guía <número>
 *
 * Invariante: el espejo JAMÁS hace fallar la acción local — si no hay
 * documento, no hay puerto ERP o el espejo responde 404, se audita
 * REFLECTION_PENDING (sin secretos) y se sigue con la vida.
 */
export async function reflectToBsale(
  audit: AuditLogWriter,
  opts: {
    orderId: string;
    bsaleDocumentId: number | null;
    text: string;
    user?: AuthUser;
    erp?: IErpPort | null;
  },
): Promise<ReflectionOutcome> {
  const { orderId, bsaleDocumentId, text, user, erp } = opts;

  if (!bsaleDocumentId) {
    logger.log(
      `[REFLEJO] Pedido ${orderId} sin documento BSale: reflejo pendiente («${text}»).`,
    );
    await writePending(audit, orderId, 'SIN_DOCUMENTO_BSALE', text, null, user);
    return { reflection: 'pending', bsaleComment: text };
  }

  if (!erp) {
    logger.warn(
      `[REFLEJO] Pedido ${orderId} con documento ${bsaleDocumentId} pero sin puerto ERP inyectado.`,
    );
    await writePending(audit, orderId, 'SIN_PUERTO_ERP', text, bsaleDocumentId, user);
    return { reflection: 'pending', bsaleComment: text };
  }

  try {
    await erp.addDocumentComment(
      bsaleDocumentId,
      text,
    );
    logger.log(
      `[REFLEJO] ✓ Evento reflejado al documento BSale ${bsaleDocumentId} (pedido ${orderId}).`,
    );
    return { reflection: 'ok', bsaleComment: text };
  } catch (err: any) {
    const reason = String(err?.message || err);
    logger.error(
      `[REFLEJO] ✗ No se pudo reflejar al documento BSale ${bsaleDocumentId} (pedido ${orderId}): ${reason}. ` +
        'La acción local NO se ve afectada.',
    );
    await writePending(audit, orderId, reason, text, bsaleDocumentId, user);
    return { reflection: 'pending', bsaleComment: text };
  }
}

async function writePending(
  audit: AuditLogWriter,
  orderId: string,
  reason: string,
  text: string,
  bsaleDocumentId: number | null,
  user?: AuthUser,
): Promise<void> {
  await audit.write({
    userId: user?.id ?? null,
    actorRole: user?.role || 'Sistema',
    actionCode: 'REFLECTION_PENDING',
    targetRef: orderId,
    payloadDiff: {
      reason,
      text,
      ...(bsaleDocumentId !== null ? { bsaleDocumentId } : {}),
    },
  });
}
