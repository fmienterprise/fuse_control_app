import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { resolveSenderIdentity } from '../../../shared/config/fuse-sender-identity';
import {
  pickupPinFor,
  receiverDocumentType,
  resolveDeliveryType,
  roundDeclaredValuePen,
  senderDocumentType,
  splitReceiverName,
  stripPeruPhonePrefix,
} from '../domain/olva-prefill';
import {
  EMISSION_DETAILS_PROVIDER,
  EmissionDeliveryDetails,
  EmissionDetailsProvider,
} from '../flow-actions/emission-details.provider';
import { SHIPPING_DATA_PORT, ShippingDataPort } from './ports/shipping-data.port';

/**
 * S8 (T8a) — Datos saneados del pedido para autocompletar el registro de
 * envío en registrodeenvios.olvacourier.com desde la extensión `fuse-x-olva`
 * (SEDE LIMA / Independencia).
 */
@Injectable()
export class OlvaPrefillUseCase {
  private readonly logger = new Logger(OlvaPrefillUseCase.name);

  constructor(
    @Inject(SHIPPING_DATA_PORT) private readonly data: ShippingDataPort,
    @Optional()
    @Inject(EMISSION_DETAILS_PROVIDER)
    private readonly emissionDetailsProvider?: EmissionDetailsProvider,
  ) {}

  async execute(orderNumber: string): Promise<any> {
    const { order } = await this.data.findOrderWindow(orderNumber);

    const { identity } = resolveSenderIdentity();
    const senderFromEnv = Boolean(identity);
    const senderDocumentNumber = (identity?.document || '20611213388').trim();
    const senderFirstNames = (identity?.name || 'FUSE APPAREL S.A.C.').trim();
    const senderPhone = (identity?.phone || '997556605').trim();
    const senderDocType = senderDocumentType(senderDocumentNumber);

    const extraRow = await this.data.findPrefillRow(order.id);

    let deliveryDetails: EmissionDeliveryDetails | null = null;
    if (this.emissionDetailsProvider) {
      try {
        deliveryDetails = await this.emissionDetailsProvider.getDetails({
          id: order.id,
          orderNumber: order.orderNumber,
          customerName: order.customerName ?? '',
          customerDniRuc: order.customerDniRuc ?? '',
        });
      } catch (err: any) {
        this.logger.warn(
          `[OLVA_PREFILL] detalles Shopify no disponibles para ${order.orderNumber}: ${err?.message ?? err}`,
        );
        deliveryDetails = null;
      }
    }

    const receiverDocClean = String(order.customerDniRuc ?? '').replace(/\D/g, '');
    const receiverDocType = receiverDocumentType(receiverDocClean);
    const fullName = String(order.customerName ?? '').trim();
    const { firstNames: receiverFirstNames, lastName: receiverLastName } =
      splitReceiverName(fullName);

    const rawPhone = String(
      extraRow?.customer_phone || order.customerPhone || deliveryDetails?.receiverPhone || '',
    ).trim();
    // Shalom espera teléfono sin prefijo +51 (solo 9 dígitos)
    const receiverPhone = stripPeruPhonePrefix(rawPhone);
    const destinationAddress = String(
      extraRow?.customer_address || order.customerAddress || deliveryDetails?.street || '',
    ).trim();
    const destinationReference = String(deliveryDetails?.reference ?? '').trim();
    const destinationDistrict = String(
      extraRow?.customer_district || order.customerDistrict || deliveryDetails?.city || '',
    ).trim();
    const destinationProvince = String(
      extraRow?.customer_province || (order as any).customerProvince || deliveryDetails?.province || '',
    ).trim();

    const rawBulto = String(extraRow?.quote_bulto ?? order.quoteBulto ?? '').trim();
    const declaredValuePen = roundDeclaredValuePen(
      Number(order.grossTotalPen ?? order.totalAmount ?? 0),
    );

    const rawExistingGuide = String(
      order.shippingGuideNumber ?? extraRow?.shipping_guide_number ?? '',
    ).trim();
    const existingGuideNumber = rawExistingGuide || null;

    const deliveryType = resolveDeliveryType(extraRow?.delivery_mode);
    const officeId = String(extraRow?.delivery_branch_id ?? '').trim() || null;
    const officeName = String(extraRow?.delivery_branch_name ?? '').trim() || null;
    const officeAddress = String(extraRow?.delivery_branch_address ?? '').trim() || null;
    const includeOffice = deliveryType === 'O' || Boolean(officeId);
    const rawSecurityCode = String(extraRow?.shipping_security_code ?? '').trim();
    const pickupPin = pickupPinFor(deliveryType, rawSecurityCode);

    return {
      success: true,
      orderId: order.id,
      orderNumber: order.orderNumber,
      salesId: order.salesId ?? null,
      senderFromEnv,
      sender: {
        documentType: senderDocType,
        documentNumber: senderDocumentNumber,
        firstNames: senderFirstNames,
        phone: senderPhone,
      },
      origin: {
        headquarterId: '43',
        headquarterName: 'SEDE LIMA',
        ubigeoCode: '150112',
        ubigeoId: '1403',
        label: 'OLVA LIMA (Independencia)',
      },
      receiver: {
        documentType: receiverDocType,
        documentNumber: receiverDocClean,
        firstNames: receiverFirstNames,
        lastName: receiverLastName,
        phone: receiverPhone,
      },
      destination: {
        address: destinationAddress,
        reference: destinationReference,
        district: destinationDistrict,
        province: destinationProvince,
        deliveryType,
        ...(includeOffice ? { officeId, officeName, officeAddress } : {}),
      },
      ...(pickupPin ? { pickupPin } : {}),
      package: {
        bulto: rawBulto || null,
        declaredValuePen,
        articleId: 227,
      },
      alreadyEmitted: Boolean(existingGuideNumber),
      existingGuideNumber,
    };
  }
}
