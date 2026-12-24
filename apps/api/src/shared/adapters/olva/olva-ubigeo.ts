/**
 * Resolución de ubigeo REAL de Olva desde su catálogo oficial (G-06, T28):
 * normalización de texto, aliases de Lima y cruce determinista ciudad·provincia
 * → distrito. Funciones puras sin I/O: el cliente las usa como respaldo cuando
 * la geocodificación no devuelve ubigeo (nunca se inventa un destino).
 */
import { OlvaDestinationContext, OlvaUbigeoEntry } from './olva-registry.types';

/** Normaliza para comparar contra el catálogo: mayúsculas, sin acentos/puntuación. */
export const normUbigeoText = (value: unknown): string =>
  String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();

/**
 * Limpia calificativos administrativos entre paréntesis que Shopify incluye en
 * regiones del Perú (ej. "Lima (provincia)" → "LIMA", "Callao (provincia constitucional)" → "CALLAO").
 */
export const parseRegionHint = (
  value: unknown,
): { text: string; explicitProvince: boolean } => {
  const raw = String(value ?? '').trim();
  const explicitProvince = /\(\s*provincia\b/i.test(raw);
  const stripped = raw.replace(/\([^)]*\)/g, ' ');
  return { text: normUbigeoText(stripped), explicitProvince };
};

/** Alias frecuentes de distritos de Lima Metropolitana escritos por clientes en Shopify. */
const LIMA_DISTRICT_ALIASES: ReadonlyArray<[string, string]> = [
  ['CERCADO DE LIMA', 'LIMA'],
  ['LIMA CERCADO', 'LIMA'],
  ['SURCO', 'SANTIAGO DE SURCO'],
  ['MAGDALENA', 'MAGDALENA DEL MAR'],
  ['CHOSICA', 'LURIGANCHO'],
  ['SJL', 'SAN JUAN DE LURIGANCHO'],
  ['SJM', 'SAN JUAN DE MIRAFLORES'],
  ['SMP', 'SAN MARTIN DE PORRES'],
  ['VES', 'VILLA EL SALVADOR'],
  ['VMT', 'VILLA MARIA DEL TRIUNFO'],
];

const containsWholePhrase = (haystack: string, needle: string): boolean => {
  if (!haystack || !needle) return false;
  return ` ${haystack} `.includes(` ${needle} `);
};

/**
 * T28 — resuelve el ubigeo de destino CRUZANDO los datos reales de la
 * dirección (ciudad · provincia) con el catálogo oficial de ubigeos de Olva.
 *
 * Reglas estrictas (deterministas, en orden):
 *   1. distrito == ciudad y el otro texto (provincia) casa con
 *      provincia/departamento del candidato → único;
 *   2. distrito == provincia y departamento == provincia → único;
 *   3. provincia == ciudad y departamento == provincia → único;
 *   4. coincidencia exacta de distrito / provincia sin ambigüedad → única;
 *   5. dentro de la provincia/departamento real del pedido, distrito oficial (o
 *      alias inequívoco de Lima) contenido como palabra completa dentro de la
 *      ciudad compuesta escrita por el cliente (ej. «Ate Santa Clara · Lima (provincia)»
 *      → ATE / LIMA / LIMA).
 * Cualquier empate NO resuelto → null: FUSE jamás elige un ubigeo al azar.
 */
export function resolveUbigeoFromCatalog(
  catalog: OlvaUbigeoEntry[],
  destination: OlvaDestinationContext,
): OlvaUbigeoEntry | null {
  const addressCard = normUbigeoText(destination.addressCard);
  const city = normUbigeoText(destination.city);
  const region = parseRegionHint(destination.province);
  const province = region.text;
  if (!addressCard && !city && !province) return null;

  const entries = (catalog ?? []).filter((e) => normUbigeoText(e.district));

  // Región derivable SOLO desde `city` cuando la provincia no viene declarada:
  // un alias de distrito de Lima/Callao fija ese departamento; si no, los
  // departamentos de las entradas que coinciden EXACTO con city en
  // departamento/provincia/distrito. Sin derivación → null: la rama
  // addressCard jamás busca a nivel nacional, porque una calle llamada
  // «El Pedregal» en SJL empataría con el distrito El Pedregal de Caylloma
  // (Arequipa) y el mapa mandaría el envío a otra región.
  const poolFromCity = (text: string): OlvaUbigeoEntry[] | null => {
    if (!text) return null;
    for (const [alias] of LIMA_DISTRICT_ALIASES) {
      if (containsWholePhrase(text, alias)) {
        return entries.filter((e) => {
          const dep = normUbigeoText(e.department);
          return dep === 'LIMA' || dep === 'CALLAO';
        });
      }
    }
    const departments = new Set(
      entries
        .filter(
          (e) =>
            normUbigeoText(e.department) === text ||
            normUbigeoText(e.province) === text ||
            normUbigeoText(e.district) === text,
        )
        .map((e) => normUbigeoText(e.department)),
    );
    if (departments.size === 0) return null;
    return entries.filter((e) => departments.has(normUbigeoText(e.department)));
  };

  // A full address is more specific than a possibly generic district field
  // (production #1746: customer_district=Lima, address contains Puente Piedra).
  // Resolve only an unambiguous official district in the stated region; a tie
  // fails closed and must fall through to the legacy city/province behavior.
  if (addressCard) {
    const addressPool = province
      ? entries.filter(
          (e) =>
            normUbigeoText(e.province) === province ||
            normUbigeoText(e.department) === province,
        )
      : city
        ? (poolFromCity(city) ?? [])
        : entries;
    // Strip only a trailing segment that merely repeats the stated region.
    // A substantive final segment (as in production #1746) is address evidence
    // and must remain; a one-segment address is never reduced to empty.
    const addressSegments = String(destination.addressCard ?? '').split(',');
    const trailingSegment = addressSegments[addressSegments.length - 1];
    const addressLead =
      addressSegments.length > 1 && normUbigeoText(trailingSegment) === province
        ? normUbigeoText(addressSegments.slice(0, -1).join(','))
        : addressCard;
    const contained = addressPool
      .map((entry) => ({ entry, district: normUbigeoText(entry.district) }))
      .filter(({ district }) => district.length >= 3 && containsWholePhrase(addressLead, district));
    if (contained.length > 0) {
      if (contained.length === 1) return contained[0].entry;
      // Multiple official district names in one free-form address are
      // ambiguous even when one name is longer (e.g. "Puente Piedra y Los
      // Olivos"). Never choose one silently.
      return null;
    }
  }

  if (!city && !province) return null;

  const only = (candidates: OlvaUbigeoEntry[]): OlvaUbigeoEntry | null =>
    candidates.length === 1 ? candidates[0] : null;
  const matchesDistrict = (text: string) => (e: OlvaUbigeoEntry) =>
    normUbigeoText(e.district) === text;
  const matchesRegion = (e: OlvaUbigeoEntry): boolean => {
    if (!province) return true;
    if (region.explicitProvince) {
      return normUbigeoText(e.province) === province;
    }
    return (
      normUbigeoText(e.province) === province ||
      normUbigeoText(e.department) === province
    );
  };
  /** El OTRO texto de la dirección casa con provincia/departamento/del candidato. */
  const otherMatches = (e: OlvaUbigeoEntry): boolean =>
    matchesRegion(e) &&
    (!city ||
      normUbigeoText(e.province) === city ||
      normUbigeoText(e.department) === city ||
      normUbigeoText(e.district) === city);

  const resolveCompositeInRegion = (): OlvaUbigeoEntry | null => {
    if (!city) return null;
    const pool = province ? entries.filter(matchesRegion) : entries;
    if (pool.length === 0) return null;

    // 5a) Alias inequívoco de distrito (solo en Lima/Callao; sin provincia
    // declarada, el propio alias fija la región Lima/Callao)
    if (!province || province === 'LIMA' || province === 'CALLAO') {
      const aliasPool = province
        ? pool
        : pool.filter((e) => {
            const dep = normUbigeoText(e.department);
            return dep === 'LIMA' || dep === 'CALLAO';
          });
      for (const [alias, canonical] of LIMA_DISTRICT_ALIASES) {
        if (containsWholePhrase(city, alias)) {
          const hit = only(aliasPool.filter(matchesDistrict(canonical)));
          if (hit) return hit;
        }
      }
    }

    // 5b) Distrito oficial contenido como palabra completa dentro de `city`
    //     (ej. "ATE" en "ATE SANTA CLARA", "LOS OLIVOS" en "LOS OLIVOS PRO").
    const contained = pool
      .map((entry) => ({ entry, dist: normUbigeoText(entry.district) }))
      .filter(({ dist }) => dist.length >= 3 && containsWholePhrase(city, dist));

    if (contained.length === 0) return null;
    const maxLen = Math.max(...contained.map((c) => c.dist.length));
    const longest = contained.filter((c) => c.dist.length === maxLen).map((c) => c.entry);
    return only(longest);
  };

  const tiers: Array<() => OlvaUbigeoEntry | null> = [
    () => (city ? only(entries.filter(matchesDistrict(city)).filter(otherMatches)) : null),
    () => (province ? only(entries.filter(matchesDistrict(province)).filter(otherMatches)) : null),
    () =>
      province
        ? only(
            entries.filter((e) => normUbigeoText(e.province) === province).filter(otherMatches),
          )
        : null,
    () => (city ? only(entries.filter(matchesDistrict(city))) : null),
    () => resolveCompositeInRegion(),
    () => (province ? only(entries.filter(matchesDistrict(province))) : null),
    () =>
      province ? only(entries.filter((e) => normUbigeoText(e.province) === province)) : null,
  ];

  for (const tier of tiers) {
    const hit = tier();
    if (hit) return hit;
  }
  return null;
}
