const ORDER_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * El operador puede referenciar un pedido por id UUID o por su número
 * (`#1744`, `TK08-1065`): la ruta decide la consulta, nunca el formato
 * inventado.
 */
export function isOrderUuid(value: string): boolean {
  return ORDER_UUID_RE.test(value);
}
