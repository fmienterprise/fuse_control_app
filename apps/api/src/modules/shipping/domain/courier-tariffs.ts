/**
 * F5 hallazgo #2 — TABLA DE TARIFAS OFICIALES: única fuente de verdad de
 * los fletes Shalom/Olva en el backend. Antes estos valores estaban
 * hardcodeados en `apps/web …/sales/view/page.tsx` (SHALOM_TARIFFS /
 * OLVA_TARIFFS) y `confirm-quote` aceptaba cualquier string; ahora el
 * dominio los posee, `confirm-quote` deriva la tarifa desde aquí y el
 * front solo muestra lo que la API devuelve.
 *
 * Fuente de los números: `analisis/flujos-envios-recojos-tarifas.md` §4
 * (tarifario oficial Shalom/Olva, nov 2026) — portados VERBATIM desde el
 * front, incluido el guion largo «–» (U+2013) de los rangos. Cualquier
 * cambio de tarifa es un cambio de contrato visible en su spec.
 *
 * Módulo puro: datos + consultas. Sin I/O, sin Nest, sin excepciones —
 * lo desconocido se devuelve `null`/`[]` y el flujo decide el error.
 */

/** Courier con tarifa fija publicada por FUSE (recojo es un modo, no courier). */
export type TariffCourier = 'shalom' | 'olva';
export type TariffZona = 'lima' | 'provincia';
export type ShalomBulto = 'sobre' | 'caja_xs' | 'caja_s' | 'caja_m';
export type OlvaBulto = 'sobre' | 'caja_xs' | 'caja_s';

/** Shalom — agencia → agencia desde Lima (varía por destino, sin tabla por zona). */
export const SHALOM_TARIFFS: Readonly<Record<ShalomBulto, string>> = {
  sobre: 'S/ 8.00', // Sobre A4 / XXS ~1 kg
  caja_xs: 'S/ 12.00', // Paquete S hasta 2 kg
  caja_s: 'S/ 13.00 – 18.00', // Paquete M hasta 5 kg
  caja_m: 'S/ 18.00 – 25.00', // Paquete L hasta 10 kg
};

/** Olva — por zona: Lima/Callao y provincia (cercana–lejana combinada). */
export const OLVA_TARIFFS: Readonly<Record<OlvaBulto, Readonly<Record<TariffZona, string>>>> = {
  sobre: { lima: 'S/ 9.90', provincia: 'S/ 12.00 – 20.00' },
  caja_xs: { lima: 'S/ 13.00 – 16.00', provincia: 'S/ 18.00 – 28.00' },
  caja_s: { lima: 'S/ 18.00 – 22.00', provincia: 'S/ 25.00 – 35.00' },
};

/** Recojo en tienda (doc 49): el flete es S/ 0.00 (§1 del documento de flujos). */
export const RECOJO_TARIFF = 'S/ 0.00';

/**
 * Tarifa oficial para courier/bulto/zona; `null` cuando la combinación no
 * existe en la tabla (FUSE jamás inventa ni extrapola una tarifa).
 * Shalom no tiene dimensión de zona: la fila se devuelve igual para ambas.
 */
export function officialTariff(courier: string, bulto: string, zona: string): string | null {
  if (courier === 'shalom') {
    return SHALOM_TARIFFS[bulto as ShalomBulto] ?? null;
  }
  if (courier === 'olva') {
    return OLVA_TARIFFS[bulto as OlvaBulto]?.[zona as TariffZona] ?? null;
  }
  return null;
}

/**
 * Tarifas oficiales publicadas para un courier/bulto (cualquier zona):
 * el conjunto de valores que un cliente puede eco-ar sin estar alterando
 * la cotización. `[]` cuando el courier/bulto no tiene tabla.
 */
export function officialTariffsFor(courier: string, bulto: string): string[] {
  if (courier === 'shalom') {
    const value = SHALOM_TARIFFS[bulto as ShalomBulto];
    return value ? [value] : [];
  }
  if (courier === 'olva') {
    const row = OLVA_TARIFFS[bulto as OlvaBulto];
    return row ? [row.lima, row.provincia] : [];
  }
  return [];
}
