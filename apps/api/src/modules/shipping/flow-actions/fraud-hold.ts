import { BadRequestException } from '@nestjs/common';

/**
 * HU-007 CA-5 / FT-004 RF-006 — «bloqueo por contracargo».
 *
 * `orders_journal.fraud_hold` es una columna AÑADIDA con SQL plano (nunca
 * `prisma db push/migrate`): la leen la emisión de documentos, las acciones
 * de guía y el despacho. Mientras el pedido esté retenido NO se emite guía ni
 * se despacha, con el mensaje de negocio exacto (sin jerga técnica).
 */
export const FRAUD_HOLD_BLOCK_MESSAGE =
  'Pedido en retención por contracargo — libéralo antes de continuar';

/** La verificación no pudo ejecutarse: se bloquea (fail-closed) con mensaje honesto. */
export const FRAUD_HOLD_CHECK_FAILED_MESSAGE =
  'No se pudo verificar la retención del pedido: inténtalo de nuevo en unos segundos.';

interface PrismaLike {
  $queryRaw(...args: any[]): Promise<any[]>;
  /** Fase 3: superficie tipada `orders_journal` (solo columnas declaradas). */
  orderJournal?: {
    findFirst?(args: any): Promise<any | null>;
    findMany?(args?: any): Promise<any[]>;
  };
  /** Fase 3: modelo tipado `orders` + satélite `order_shipments`. */
  order?: {
    findUnique?(args: any): Promise<any | null>;
    findMany?(args?: any): Promise<any[]>;
  };
  orderShipment?: {
    findUnique?(args: any): Promise<any | null>;
    findMany?(args?: any): Promise<any[]>;
  };
}

export interface FraudHoldState {
  held: boolean;
  reason: string | null;
}

/**
 * Estado de retención por contracargo del pedido (Fase 3: modelo tipado
 * `orders.isFraudHeld` + `fraud_hold_meta`, cruzado por `salesId`; se ejecuta
 * como guard ANTES de cualquier escritura, con el espejo ya sincronizado).
 * Si la fila no existe se responde «sin retención»: el caller ya validó que
 * el pedido existe antes de llegar aquí. Sin superficie tipada se propaga el
 * error (fail-closed, igual que con el SQL plano).
 */
export async function loadFraudHold(
  prisma: PrismaLike,
  orderId: string,
): Promise<FraudHoldState> {
  if (
    typeof prisma.orderJournal?.findFirst !== 'function' ||
    typeof prisma.order?.findUnique !== 'function'
  ) {
    throw new Error('modelo tipado orders/order_shipments no disponible');
  }
  const journal = await prisma.orderJournal.findFirst({
    where: { id: orderId },
    select: { salesId: true },
  });
  if (!journal) return { held: false, reason: null };
  const typed = await prisma.order.findUnique({
    where: { salesId: journal.salesId },
    select: { isFraudHeld: true, fraudHoldMeta: true },
  });
  if (!typed) return { held: false, reason: null };
  const meta = typed.fraudHoldMeta ?? null;
  return { held: typed.isFraudHeld === true, reason: meta?.reason ?? null };
}

/**
 * Guard duro: lanza 400 con el mensaje de negocio si el pedido está retenido.
 * Si la verificación FALLA se bloquea igual (fail-closed): ante la duda no se
 * emite ni se despacha.
 */
export async function assertNotFraudHeld(prisma: PrismaLike, orderId: string): Promise<void> {
  let state: FraudHoldState;
  try {
    state = await loadFraudHold(prisma, orderId);
  } catch {
    throw new BadRequestException(FRAUD_HOLD_CHECK_FAILED_MESSAGE);
  }
  if (state.held) {
    throw new BadRequestException(FRAUD_HOLD_BLOCK_MESSAGE);
  }
}
