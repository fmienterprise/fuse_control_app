import { NotFoundException } from '@nestjs/common';

/**
 * Persistencia de las columnas AÑADIDAS con SQL plano del flujo de
 * envíos/recojos (T15). El cliente Prisma no las conoce, por eso la lectura
 * y la escritura usan $queryRaw / $executeRaw. Solo se agregan columnas;
 * el estado fiscal (`state`) JAMÁS se modifica desde este flujo.
 *
 * Columnas (ADD ONLY, verificado en BD):
 *   shipping_flow_state · quote_bulto · quote_zona · quote_tariff_pen
 *   (más las existentes: shipping_carrier, shipping_guide_number,
 *    responsibleName, responsibleAt)
 */
export interface SalesFlowOrderRow {
  id: string;
  orderNumber: string;
  shopifyOrderId?: string | null;
  documentTypeId: number | null;
  bsaleDocumentId: number | null;
  shipping_flow_state: string | null;
  shipping_carrier: string | null;
  shipping_guide_number: string | null;
  responsibleName: string | null;
  responsibleAt: Date | string | null;
  quote_bulto: string | null;
  quote_zona: string | null;
  quote_tariff_pen: string | null;
  customer_address: string | null;
  delivery_mode?: string | null;
}

/** Estados del flujo de despacho (separados del fiscal OrderState). */
export const SALES_FLOW_STATES = {
  QUOTE_CONFIRMED: 'QUOTE_CONFIRMED',
  PREPARED: 'PREPARED',
  DELIVERED_STORE: 'DELIVERED_STORE',
  DISPATCHED: 'DISPATCHED',
} as const;

export type SalesFlowState = (typeof SALES_FLOW_STATES)[keyof typeof SALES_FLOW_STATES];

interface PrismaLike {
  $executeRaw(...args: any[]): Promise<number>;
  $queryRaw(...args: any[]): Promise<any[]>;
  /** Fase 3: superficie tipada (solo columnas declaradas del legado). */
  orderJournal?: {
    findFirst?(args: any): Promise<any | null>;
    findMany?(args?: any): Promise<any[]>;
  };
  /** Fase 3: modelo tipado `orders` + satélite `order_shipments`. */
  order?: {
    findUnique?(args: any): Promise<any | null>;
    findMany?(args?: any): Promise<any[]>;
  };
}

/**
 * Carga el pedido por su id (uuid) con todas las columnas de flujo.
 * NotFound si no existe o si el id no es un uuid válido.
 *
 * Fase 3 (T5/S2): las columnas de flujo salen del modelo tipado
 * `orders` + `order_shipments` (JSONB quote/destination) cruzando por
 * `salesId` y se proyectan a la MISMA forma legada (los consumidores de los
 * flow-actions no cambian). Siempre se ejecuta ANTES de cualquier
 * escritura del flujo, con el espejo sincronizado.
 */
export async function loadSalesFlowOrder(
  prisma: PrismaLike,
  orderId: string,
): Promise<SalesFlowOrderRow> {
  const notFound = () => {
    throw new NotFoundException(`Pedido ${orderId} no encontrado.`);
  };
  let journal: any;
  try {
    journal = await prisma.orderJournal?.findFirst?.({
      where: { id: orderId },
      select: {
        id: true,
        orderNumber: true,
        shopifyOrderId: true,
        documentTypeId: true,
        bsaleDocumentId: true,
        salesId: true,
      },
    });
  } catch {
    notFound();
  }
  if (!journal) notFound();
  let shipment: any = null;
  let customerAddress: string | null = null;
  try {
    const typed = await prisma.order?.findUnique?.({
      where: { salesId: journal.salesId },
      select: {
        shipment: {
          select: {
            flowState: true,
            carrier: true,
            guideNumber: true,
            preparedBy: true,
            preparedAt: true,
            deliveryMode: true,
            destination: true,
            quote: true,
          },
        },
      },
    });
    shipment = typed?.shipment ?? null;
    customerAddress = shipment?.destination?.address ?? null;
  } catch {
    // Espejo no disponible: las columnas de flujo responden como ausentes.
  }
  const quote = shipment?.quote ?? null;
  return {
    id: journal.id,
    orderNumber: journal.orderNumber,
    shopifyOrderId: journal.shopifyOrderId ?? null,
    documentTypeId: journal.documentTypeId ?? null,
    bsaleDocumentId: journal.bsaleDocumentId ?? null,
    shipping_flow_state: shipment?.flowState ?? null,
    shipping_carrier: shipment?.carrier ?? null,
    shipping_guide_number: shipment?.guideNumber ?? null,
    responsibleName: shipment?.preparedBy ?? null,
    responsibleAt: shipment?.preparedAt ?? null,
    quote_bulto: quote?.bulto ?? null,
    quote_zona: quote?.zona ?? null,
    quote_tariff_pen: quote?.tariffPen ?? null,
    customer_address: customerAddress,
    delivery_mode: shipment?.deliveryMode ?? null,
  };
}

/** dd/MM/yyyy en zona de Perú — formato del reflejo HU-011 en BSale. */
export function formatFechaEs(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
}

/** Etiqueta humana del courier para auditoría/historial. */
export function courierLabel(courier: string): string {
  if (courier === 'olva') return 'Olva Courier';
  if (courier === 'shalom') return 'Shalom Pro';
  if (courier === 'recojo') return 'Recojo en tienda (FUSE)';
  return courier;
}
