import { OLVA_TARIFFS, SHALOM_TARIFFS } from './courier-tariffs';

/**
 * Auditoría L17 hallazgo #6 — TABLAS DE BULTOS/PAQUETES en el DOMINIO.
 *
 * El front (`apps/web …/sales/view/page.tsx`) poseía `BULTOS` (377-382),
 * `OLVA_BULTOS` (385) y `OLVA_PACKAGES` (396-416, tablas oficiales de
 * registrodeenvios.olvacourier.com): quedan portadas VERBATIM aquí y se
 * sirven por el catálogo de Olva para que el Frontend V2 pinte las opciones
 * que la API devuelve y jamás hardcodee las restricciones de paquetes
 * («Olva no sirve Caja M»: Olva publica hasta Grande ~5 kg y Caja M no
 * tiene tarifa oficial en la tabla).
 *
 * La disponibilidad por courier se deriva de la MISMA tabla de tarifas que
 * cotiza y confirma (`courier-tariffs.ts`): no hay una segunda lista que
 * pueda divergir.
 *
 * Módulo puro: datos + consultas. Sin I/O, sin Nest, sin Prisma.
 */

/** Ids de bulto de la calculadora de cotización (page.tsx:375). */
export type BultoId = 'sobre' | 'caja_xs' | 'caja_s' | 'caja_m';

/** Tipos de paquete Olva (page.tsx:387). */
export type OlvaPackageId = 'sobre' | 'xxs' | 'xs' | 's' | 'm' | 'l' | 'xl' | 'custom';

/** page.tsx:377-382 — etiquetas de las tarifas oficiales (verbatim). */
export const BULTOS: ReadonlyArray<{ id: BultoId; label: string; note: string }> = [
  { id: 'sobre', label: 'Sobre / Prenda ligera', note: '~1 kg' },
  { id: 'caja_xs', label: 'Caja XS', note: '1 prenda · hasta 2 kg' },
  { id: 'caja_s', label: 'Caja S', note: 'pack · hasta 5 kg' },
  { id: 'caja_m', label: 'Caja M', note: 'hasta 10 kg' },
];

/**
 * page.tsx:385 — «Olva publica hasta Grande (~5 kg); Caja M no tiene tarifa
 * oficial en la tabla»: los bultos de Olva SON las claves de su tabla de
 * tarifas (fuente única con `courier-tariffs`).
 */
export const OLVA_BULTOS: readonly BultoId[] = Object.keys(OLVA_TARIFFS) as BultoId[];

/** page.tsx:396-416 — paquetes oficiales de registrodeenvios.olvacourier.com. */
export interface OlvaPackage {
  id: OlvaPackageId;
  label: string;
  note: string;
  shipmentType: '1' | '2';
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  bultoFallback: BultoId;
}

export const OLVA_PACKAGES: readonly OlvaPackage[] = [
  { id: 'sobre', label: 'Sobre', note: 'Hasta 0.2 kg', shipmentType: '1', weightKg: 0.2, lengthCm: 0, widthCm: 0, heightCm: 0, bultoFallback: 'sobre' },
  { id: 'xxs', label: 'XXS', note: 'Hasta 20×15×10 cm · 0.5 kg', shipmentType: '2', weightKg: 0.5, lengthCm: 20, widthCm: 15, heightCm: 10, bultoFallback: 'caja_xs' },
  { id: 'xs', label: 'XS', note: 'Hasta 25×16×15 cm · 1 kg', shipmentType: '2', weightKg: 1, lengthCm: 25, widthCm: 16, heightCm: 15, bultoFallback: 'caja_xs' },
  { id: 's', label: 'S', note: 'Hasta 30×25×16 cm · 2 kg', shipmentType: '2', weightKg: 2, lengthCm: 30, widthCm: 25, heightCm: 16, bultoFallback: 'caja_s' },
  { id: 'm', label: 'M', note: 'Hasta 35×27×19 cm · 3 kg', shipmentType: '2', weightKg: 3, lengthCm: 35, widthCm: 27, heightCm: 19, bultoFallback: 'caja_s' },
  { id: 'l', label: 'L', note: 'Hasta 40×30×25 cm · 5 kg', shipmentType: '2', weightKg: 5, lengthCm: 40, widthCm: 30, heightCm: 25, bultoFallback: 'caja_s' },
  { id: 'xl', label: 'XL', note: 'Hasta 45×32×29 cm · 7 kg', shipmentType: '2', weightKg: 7, lengthCm: 45, widthCm: 32, heightCm: 29, bultoFallback: 'caja_s' },
  { id: 'custom', label: 'Medidas personalizadas', note: 'Largo · Ancho · Alto · Peso', shipmentType: '2', weightKg: 1, lengthCm: 25, widthCm: 16, heightCm: 15, bultoFallback: 'caja_s' },
];

/**
 * Regla de disponibilidad por courier (page.tsx:2870 `bultoOptions`): cada
 * courier ofrece SOLO los bultos con tarifa oficial publicada — Olva sin
 * Caja M, Shalom con las 4, couriers sin tabla → `[]`.
 */
export function courierBultos(courier: string): BultoId[] {
  if (courier === 'olva') return [...OLVA_BULTOS];
  if (courier === 'shalom') return Object.keys(SHALOM_TARIFFS) as BultoId[];
  return [];
}
