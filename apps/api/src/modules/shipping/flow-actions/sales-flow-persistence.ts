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
}

/**
 * Carga el pedido por su id (uuid) con todas las columnas de flujo.
 * NotFound si no existe o si el id no es un uuid válido.
 */
export async function loadSalesFlowOrder(
  prisma: PrismaLike,
  orderId: string,
): Promise<SalesFlowOrderRow> {
  let rows: any[];
  try {
    rows = await prisma.$queryRaw`
      SELECT id, "orderNumber", "shopifyOrderId", "documentTypeId", "bsaleDocumentId",
             shipping_flow_state, shipping_carrier, shipping_guide_number,
             "responsibleName", "responsibleAt",
             quote_bulto, quote_zona, quote_tariff_pen,
             customer_address, delivery_mode
        FROM orders_journal
       WHERE id = ${orderId}::uuid
    `;
  } catch {
    throw new NotFoundException(`Pedido ${orderId} no encontrado.`);
  }
  if (!rows?.[0]) {
    throw new NotFoundException(`Pedido ${orderId} no encontrado.`);
  }
  return rows[0] as SalesFlowOrderRow;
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
