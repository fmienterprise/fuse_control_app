export interface OlvaUbigeoItem {
  ubigeoId: string;
  ubigeoCode: string;
  department: string;
  province: string;
  district: string;
  label: string;
}

/** Etiqueta visible «distrito · provincia · departamento (ubigeo)». */
export function olvaUbigeoLabel(u: {
  district?: unknown;
  province?: unknown;
  department?: unknown;
  ubigeo_code?: unknown;
}): string {
  return `${u.district} · ${u.province} · ${u.department} (${u.ubigeo_code})`;
}

/** Catálogo oficial de ubigeos de Olva → items saneados y ordenados (es-PE). */
export function toOlvaUbigeoItems(raw: any[]): OlvaUbigeoItem[] {
  return raw
    .filter((u: any) => u?.ubigeo_id && u?.district)
    .map((u: any) => ({
      ubigeoId: String(u.ubigeo_id),
      ubigeoCode: String(u.ubigeo_code || ''),
      department: String(u.department || ''),
      province: String(u.province || ''),
      district: String(u.district || ''),
      label: olvaUbigeoLabel(u),
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'es'));
}

export interface OlvaOfficeItem {
  officeId: string;
  officeCode: string;
  name: string;
  address: string;
  ubigeoId: string;
  ubigeoCode: string;
  department: string;
  province: string;
  district: string;
  officeType: string;
  label: string;
  searchKey: string;
}

/** Normalización de búsqueda sin acentos, en minúsculas y sin espacios de más. */
export function normalizeSearchText(value: unknown): string {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/** Oficinas/agentes Olva (pickup) → items saneados con clave de búsqueda. */
export function toOlvaOfficeItems(raw: any[]): OlvaOfficeItem[] {
  return raw
    .filter((o: any) => Boolean(String(o?.office_id ?? '').trim()) && o?.pickup_shipment !== false)
    .map((o: any) => {
      const officeId = String(o.office_id).trim();
      const officeCode = String(o.office_code ?? '').trim();
      const name = String(o.office_name ?? '').trim();
      const address = String(o.office_address ?? '').trim();
      const ubigeoId = String(o.ubigeo_id ?? '').trim();
      const officeUbigeoCode = String(o.ubigeo_code ?? '').trim();
      const department = String(o.department ?? '').trim();
      const province = String(o.province ?? '').trim();
      const district = String(o.district ?? '').trim();
      const officeType = String(o.office_type ?? '').trim();
      const location = [district, department].filter(Boolean).join(', ');
      const label = location ? `${name} · ${location}` : name;
      const searchKey = normalizeSearchText(
        [name, address, district, province, department, officeCode, officeUbigeoCode]
          .filter(Boolean)
          .join(' '),
      );
      return {
        officeId,
        officeCode,
        name,
        address,
        ubigeoId,
        ubigeoCode: officeUbigeoCode,
        department,
        province,
        district,
        officeType,
        label,
        searchKey,
      };
    });
}

/** Filtro por ubigeo (coincidencia exacta) y por tokens de búsqueda (AND). */
export function filterOlvaOffices(
  items: OlvaOfficeItem[],
  opts: { ubigeoCode?: string; query?: string },
): OlvaOfficeItem[] {
  const cleanUbigeo = String(opts.ubigeoCode ?? '').trim();
  const queryTokens = normalizeSearchText(opts.query).split(/\s+/).filter(Boolean);
  return items
    .filter((item) => (!cleanUbigeo ? true : item.ubigeoCode === cleanUbigeo))
    .filter((item) =>
      queryTokens.length === 0 ? true : queryTokens.every((token) => item.searchKey.includes(token)),
    );
}

/** Orden estable por etiqueta en español. */
export function sortOlvaCatalogItems<T extends { label: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => a.label.localeCompare(b.label, 'es'));
}
