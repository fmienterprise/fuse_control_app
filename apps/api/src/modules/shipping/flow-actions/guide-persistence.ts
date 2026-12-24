import { NotFoundException } from '@nestjs/common';

/**
 * Persistencia de las columnas shipping_* de orders_journal.
 *
 * Son columnas AÑADIDAS con SQL plano (ALTER TABLE) — el cliente Prisma no
 * las conoce, por eso la escritura y la lectura de confirmación usan
 * $executeRaw / $queryRaw. Solo se agregan columnas; no se modifica nada
 * existente.
 */
export interface GuidePersistenceRow {
  shipping_carrier?: string | null;
  shipping_guide_number?: string | null;
  shipping_security_code?: string | null;
  shipping_shalom_clave?: string | null;
  shipping_document_url?: string | null;
  shipping_emitted_at?: Date | string | null;
  shipping_emission_source?: string | null;
  /** OSE id real devuelto por la courier (Shalom: envia_ya/service_order/save). */
  shipping_ose_id?: number | null;
}

export interface GuideRecord {
  orderId: string;
  carrier: 'shalom' | 'olva';
  guideNumber: string;
  securityCode?: string | null;
  /** Clave manual de 4 dígitos que el operador registra al emitir el envío en
   * Shalom (distinta del código de guía). La exige la courier para cerrar el
   * registro. Para Olva no existe (entrega a domicilio): siempre null. */
  shalomClave?: string | null;
  documentUrl?: string | null;
  /** 'courier_api' = emitida por la API real · 'manual_operator' = registrada a mano */
  source: 'courier_api' | 'manual_operator';
  /** OSE id real (para volver a pedir el rótulo/ticket con un token fresco). La columna es TEXT: se envía como texto (nunca como entero) para que el UPDATE no falle. */
  oseId?: number | null;
}

interface PrismaLike {
  orderJournal: {
    findMany(args: any): Promise<any[]>;
    findFirst?(args: any): Promise<any | null>;
    findUnique?(args: any): Promise<any | null>;
  };
  $executeRaw(...args: any[]): Promise<number>;
  $queryRaw(...args: any[]): Promise<any[]>;
}

/**
 * Busca la orden primero en la ventana de 50 recientes (mismo orden que el
 * listado) y, si está en página 2+ (p. ej. tras ingesta multi-canal BSale),
 * hace fallback directo por `orderNumber` o `bsaleSerialNumber`.
 */
export async function findOrderInWindow(
  prisma: PrismaLike,
  orderNumber: string,
): Promise<{ order: any; idx: number }> {
  const orders = await prisma.orderJournal.findMany({
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  const idx = orders.findIndex(
    (o) => o.orderNumber === orderNumber || o.bsaleSerialNumber === orderNumber,
  );
  if (idx >= 0) {
    return { order: orders[idx], idx };
  }

  let found: any = null;
  if (typeof prisma.orderJournal.findFirst === 'function') {
    found = await prisma.orderJournal.findFirst({
      where: { orderNumber },
      orderBy: { createdAt: 'desc' },
    });
    if (!found) {
      found = await prisma.orderJournal.findFirst({
        where: { bsaleSerialNumber: orderNumber },
        orderBy: { createdAt: 'desc' },
      });
    }
  } else if (typeof prisma.orderJournal.findUnique === 'function') {
    found = await prisma.orderJournal.findUnique({
      where: { orderNumber },
    });
  }

  if (!found) {
    throw new NotFoundException(`Orden ${orderNumber} no encontrada en el journal de pedidos`);
  }
  return { order: found, idx: orders.length };
}

/**
 * Courier ya elegido/confirmado del pedido (columna shipping_carrier, la
 * escribe confirm-quote o la emisión). Null cuando nunca se cotizó.
 * Es la fuente de verdad de la resolución T19b de emit-guide/register-guide.
 */
export async function loadPersistedCarrier(
  prisma: PrismaLike,
  orderId: string,
): Promise<string | null> {
  try {
    const rows: any[] = await prisma.$queryRaw`
      SELECT shipping_carrier
        FROM orders_journal
       WHERE id = ${orderId}::uuid
    `;
    return rows?.[0]?.shipping_carrier ?? null;
  } catch {
    return null;
  }
}

/**
 * Estado REAL de la guía persistido (una sola lectura): courier, número de
 * guía y DOCUMENTO de la courier.
 *
 * Prevención de pérdida de datos (DATA LOSS #1731, 2026-11-24): el PDF que
 * Olva devuelve en la emisión es IRRECUPERABLE (no existe endpoint público
 * para re-descargarlo por número de guía — ver apps/api/docs/
 * olva-endpoints-evidencia.json), así que quien re-escribe la guía debe
 * conocer el documento antes de decidir si conservarlo o sustituirlo.
 */
export interface PersistedGuideState {
  carrier: string | null;
  guideNumber: string | null;
  documentUrl: string | null;
  deliveryMode?: string | null;
}

export async function loadPersistedGuideState(
  prisma: PrismaLike,
  orderId: string,
): Promise<PersistedGuideState> {
  try {
    const rows: any[] = await prisma.$queryRaw`
      SELECT shipping_carrier, shipping_guide_number, shipping_document_url, delivery_mode
        FROM orders_journal
       WHERE id = ${orderId}::uuid
    `;
    const row = rows?.[0];
    return {
      carrier: row?.shipping_carrier ?? null,
      guideNumber: row?.shipping_guide_number ?? null,
      documentUrl: row?.shipping_document_url ?? null,
      deliveryMode: row?.delivery_mode ?? null,
    };
  } catch {
    return { carrier: null, guideNumber: null, documentUrl: null, deliveryMode: null };
  }
}

export async function loadPersistedDeliveryMode(
  prisma: PrismaLike,
  orderId: string,
): Promise<string | null> {
  try {
    const rows: any[] = await prisma.$queryRaw`
      SELECT delivery_mode
        FROM orders_journal
       WHERE id = ${orderId}::uuid
    `;
    return rows?.[0]?.delivery_mode ?? null;
  } catch {
    return null;
  }
}

/**
 * Tier de bulto COTIZADA del pedido (`quote_bulto`, columna añadida con SQL
 * plano): «Caja XS» / «caja_m» / … Null cuando nunca se cotizó. La emisión
 * usa esa caja (bulto POR ENVÍO, T26); sin tier → el adaptador cae en su
 * constante actual.
 */
export async function loadQuoteBulto(
  prisma: PrismaLike,
  orderId: string,
): Promise<string | null> {
  try {
    const rows: any[] = await prisma.$queryRaw`
      SELECT quote_bulto
        FROM orders_journal
       WHERE id = ${orderId}::uuid
    `;
    return rows?.[0]?.quote_bulto ?? null;
  } catch {
    return null;
  }
}

/**
 * Escribe lo que devolvió la courier y lo LEE DE VUELTA para responder con
 * el valor realmente persistido (nunca con el eco del request).
 */
export async function persistGuideRecord(
  prisma: PrismaLike,
  record: GuideRecord,
): Promise<GuidePersistenceRow | null> {
  // Nota: `orders_journal.id` es uuid en Postgres — el parámetro se envía como
  // text, por eso se necesita el cast explícito (::uuid) en ambas consultas.
  await prisma.$executeRaw`
    UPDATE orders_journal
       SET shipping_carrier = ${record.carrier},
           shipping_guide_number = ${record.guideNumber},
           shipping_security_code = ${record.securityCode ?? null},
           shipping_shalom_clave = ${record.shalomClave ?? null},
           shipping_document_url = ${record.documentUrl ?? null},
           shipping_emitted_at = NOW(),
           shipping_emission_source = ${record.source},
           shipping_ose_id = ${
             record.oseId === null || record.oseId === undefined ? null : String(record.oseId)
           }
     WHERE id = ${record.orderId}::uuid
  `;
  const rows = await prisma.$queryRaw`
    SELECT shipping_carrier, shipping_guide_number, shipping_security_code,
           shipping_shalom_clave, shipping_document_url, shipping_emitted_at,
           shipping_emission_source, shipping_ose_id
      FROM orders_journal
     WHERE id = ${record.orderId}::uuid
  `;
  return rows?.[0] ?? null;
}
