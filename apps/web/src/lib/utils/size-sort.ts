// Orden estándar de tallas compartido entre /inventory y /mappings.
const SIZE_ORDER: Record<string, number> = {
  XS: 0,
  S: 1,
  M: 2,
  L: 3,
  XL: 4,
  XXL: 5,
  Única: 6,
  UNICA: 6,
};

export function sizeSortIndex(size: string): number {
  const normalized = (size || '').trim();
  return SIZE_ORDER[normalized] ?? SIZE_ORDER[normalized.toUpperCase()] ?? 99;
}
