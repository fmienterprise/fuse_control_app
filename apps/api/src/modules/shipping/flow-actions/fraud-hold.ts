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
}

export interface FraudHoldState {
  held: boolean;
  reason: string | null;
}

/**
 * Estado de retención por contracargo del pedido (lectura directa con SQL
 * plano). Si la fila no existe se responde «sin retención»: el caller ya
 * validó que el pedido existe antes de llegar aquí.
 */
export async function loadFraudHold(
  prisma: PrismaLike,
  orderId: string,
): Promise<FraudHoldState> {
  const rows: any[] = await prisma.$queryRaw`
    SELECT fraud_hold, fraud_hold_reason
      FROM orders_journal
     WHERE id = ${orderId}::uuid
  `;
  const row = rows?.[0];
  if (!row) return { held: false, reason: null };
  return { held: row.fraud_hold === true, reason: row.fraud_hold_reason ?? null };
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
