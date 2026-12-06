/**
 * Normaliza un código SKU para comparación: uppercase, trim, sin espacios ni guiones.
 */
export function normalizeSku(val: string | null | undefined): string {
  return (val || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '');
}
