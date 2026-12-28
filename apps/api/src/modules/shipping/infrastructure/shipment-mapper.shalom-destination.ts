/**
 * Resolución de agencia Shalom desde la dirección completa — módulo extraído
 * de `shipment-mapper.service.ts` (G-06): departamentos del Perú, tokens de
 * sucursal, scope de departamento y `resolveShalomAgencyId` (señal explícita →
 * sucursal por texto → ciudad/provincia). Nunca adivina entre sedes empatadas.
 */
import {
  ShalomAgency,
  ShalomDestinationInput,
  assignShalomAgencyId,
  isPrincipalBranch,
  loadShalomAgencies,
  normalizeAgencyText,
  stripAccents,
} from './shipment-mapper.shalom-agencies';
const PERU_DEPARTMENTS = new Set([
  'AMAZONAS',
  'ANCASH',
  'APURIMAC',
  'AREQUIPA',
  'AYACUCHO',
  'CAJAMARCA',
  'CALLAO',
  'CUSCO',
  'HUANCAVELICA',
  'HUANUCO',
  'ICA',
  'JUNIN',
  'LA LIBERTAD',
  'LAMBAYEQUE',
  'LIMA',
  'LORETO',
  'MADRE DE DIOS',
  'MOQUEGUA',
  'PASCO',
  'PIURA',
  'PUNO',
  'SAN MARTIN',
  'TACNA',
  'TUMBES',
  'UCAYALI',
]);

const BRANCH_BOILERPLATE_TOKENS = new Set([
  'AGENCIA',
  'AGENCIAS',
  'SUCURSAL',
  'SEDE',
  'OFICINA',
  'SHALOM',
  'RECOJO',
  'TIENDA',
  'ENVIO',
  'ENVIOS',
  'DESTINO',
  'CO',
  'PRO',
  'AV',
  'AVDA',
  'AVENIDA',
  'JR',
  'JIRON',
  'CALLE',
  'CL',
  'PASAJE',
  'PSJ',
  'PJ',
  'URB',
  'URBANIZACION',
  'AAHH',
  'AH',
  'MZ',
  'MANZANA',
  'LT',
  'LOTE',
  'N',
  'NO',
  'NRO',
  'NUM',
  'NUMERO',
  'SN',
  'REF',
  'REFERENCIA',
  'DE',
  'DEL',
  'LA',
  'LAS',
  'LO',
  'LOS',
  'EL',
  'EN',
  'Y',
  'A',
  'AL',
  'CON',
  'POR',
  'PARA',
  'PROVINCIA',
  'DEPARTAMENTO',
  'DISTRITO',
  'CENTRO',
  'POBLADO',
  'ASOC',
  'ASOCIACION',
  'BARRIO',
  'SECTOR',
  'SEC',
  'ARRIBA',
  'FRENTE',
  'COSTADO',
  'ESPALDA',
  'ESPALDAS',
  'CUADRA',
  'CDRA',
  'CDRAS',
  'CUADRAS',
  'MEDIA',
  'UNA',
  'DOS',
  'TRES',
  'METROS',
  'MTRS',
  'CARRETERA',
  'CARR',
  'PROLONGACION',
  'PROL',
  'INTERIOR',
  'INT',
  'PISO',
]);

const BRANCH_ABBREV_MAP: Record<string, string> = {
  STA: 'SANTA',
  STO: 'SANTO',
  CUZCO: 'CUSCO',
};

function tokenizeBranchParts(raw?: string | null): { alpha: string[]; nums: string[] } {
  const cleaned = normalizeAgencyText(String(raw ?? '').replace(/\([^)]*\)/g, ' '));
  if (!cleaned) return { alpha: [], nums: [] };
  const alpha: string[] = [];
  const nums: string[] = [];
  for (const part of cleaned.split(' ')) {
    const token = BRANCH_ABBREV_MAP[part] ?? part;
    if (!token) continue;
    if (/^\d+$/.test(token)) {
      if (token.length >= 2) nums.push(token);
      continue;
    }
    if (token.length < 2 || BRANCH_BOILERPLATE_TOKENS.has(token)) continue;
    if (!alpha.includes(token)) alpha.push(token);
  }
  return { alpha, nums };
}

function normalizeDepartmentCandidate(raw?: string | null): string | null {
  const norm = normalizeAgencyText(raw);
  if (!norm) return null;
  if (norm === 'CUZCO') return 'CUSCO';
  if (
    norm === 'LIMA' ||
    norm === 'LIMA PROVINCIAS' ||
    norm === 'LIMA PROVINCIA' ||
    norm === 'LIMA DEPARTAMENTO' ||
    norm === 'LIMA METROPOLITANA'
  ) {
    return 'LIMA';
  }
  if (norm === 'CALLAO' || norm === 'PROVINCIA CONSTITUCIONAL DEL CALLAO') {
    return 'CALLAO';
  }
  return PERU_DEPARTMENTS.has(norm) ? norm : null;
}

function resolveDepartmentScope(province?: string | null, city?: string | null): string | null {
  const fromProvince = normalizeDepartmentCandidate(province);
  if (fromProvince) return fromProvince;
  const segments = [province, city]
    .filter(Boolean)
    .flatMap((v) => String(v).split(/[/,\-–—()]+/));
  for (const seg of segments) {
    const dept = normalizeDepartmentCandidate(seg);
    if (dept) return dept;
  }
  return null;
}

function extractExplicitAgencyId(
  texts: Array<string | null | undefined>,
  pool: ShalomAgency[],
  departmentScope: string | null,
): number | null {
  for (const raw of texts) {
    const text = String(raw ?? '').trim();
    if (!text) continue;
    const match = /\bAGENCIA\s*(?:#|N[°º]?\.?)?\s*(\d{1,5})\b/i.exec(stripAccents(text));
    if (!match) continue;
    const candidateId = Number(match[1]);
    const found = pool.find((a) => a.id === candidateId);
    if (!found) continue;
    if (departmentScope) {
      const foundDept = normalizeAgencyText(found.department);
      const compatible =
        foundDept === departmentScope ||
        (departmentScope === 'LIMA' && foundDept === 'CALLAO') ||
        (departmentScope === 'CALLAO' && foundDept === 'LIMA');
      if (!compatible) continue;
    }
    return found.id;
  }
  return null;
}

function assignShalomAgencyIdInPool(
  destinationText: string | null | undefined,
  pool: ShalomAgency[],
): number | null {
  const query = normalizeAgencyText(destinationText);
  if (!query || pool.length === 0) return null;

  const tiers: Array<[string, (a: ShalomAgency) => boolean]> = [
    ['district', (a) => normalizeAgencyText(a.district) === query],
    ['province', (a) => normalizeAgencyText(a.province) === query],
    ['department', (a) => normalizeAgencyText(a.department) === query],
    ['name', (a) => normalizeAgencyText(a.name) === query],
  ];

  let tier = '';
  let matched: ShalomAgency[] = [];
  for (const [name, test] of tiers) {
    matched = pool.filter(test);
    if (matched.length > 0) {
      tier = name;
      break;
    }
  }

  if (matched.length === 0) {
    const fuzzy = pool.filter((a) => {
      const haystack = [a.name, a.district, a.province, a.department]
        .map(normalizeAgencyText)
        .join(' ');
      return haystack.includes(query);
    });
    if (fuzzy.length === 1) return fuzzy[0].id;
    return null;
  }

  if (tier === 'district' && matched.length === 1) {
    const provinceMatches = pool.filter((a) => normalizeAgencyText(a.province) === query);
    if (provinceMatches.length > 1) return null;
    return matched[0].id;
  }

  if (matched.length === 1) return matched[0].id;

  const homonym = matched.filter((a) => normalizeAgencyText(a.name).includes(query));
  if (homonym.length === 1) return homonym[0].id;

  const principal = matched.filter((a) => isPrincipalBranch(normalizeAgencyText(a.name)));
  if (principal.length === 1) return principal[0].id;

  return null;
}

function matchShalomAgencyByBranchText(
  text: string | null | undefined,
  searchPool: ShalomAgency[],
  departmentScope: string | null,
): number | null {
  if (!text || searchPool.length === 0) return null;
  const { alpha: allAlpha, nums: queryNums } = tokenizeBranchParts(text);
  if (allAlpha.length === 0) return null;

  const deptTokens = new Set(
    departmentScope ? tokenizeBranchParts(departmentScope).alpha : [],
  );
  const specificTokens = allAlpha.filter((t) => !deptTokens.has(t));
  const effectiveQuery = specificTokens.length > 0 ? specificTokens : allAlpha;

  type Scored = { id: number; tier: number; matchedCount: number; numBonus: number };
  const scored: Scored[] = [];

  for (const agency of searchPool) {
    const nameParts = tokenizeBranchParts(agency.name);
    const districtParts = tokenizeBranchParts(agency.district);
    const addrParts = tokenizeBranchParts(agency.address);

    const nameSpecific = nameParts.alpha.filter((t) => !deptTokens.has(t));
    const coreNameTokens = nameSpecific.length > 0 ? nameSpecific : nameParts.alpha;

    const nameSet = new Set(nameParts.alpha);
    const nameOrDistrictSet = new Set([...nameParts.alpha, ...districtParts.alpha]);
    const allAgencySet = new Set([
      ...nameParts.alpha,
      ...districtParts.alpha,
      ...addrParts.alpha,
    ]);
    const addrNumSet = new Set([...nameParts.nums, ...addrParts.nums]);

    const numBonus = queryNums.some((n) => addrNumSet.has(n)) ? 1 : 0;

    // Tier 4: query covers 100% of the branch's distinctive name tokens (e.g. "Av. Arias Aragüez N.° 836" -> "AV. ARIAS ARAGUEZ")
    const fullNameCovered =
      coreNameTokens.length > 0 &&
      coreNameTokens.every((nt) => allAlpha.includes(nt)) &&
      (specificTokens.length === 0 || coreNameTokens.some((nt) => specificTokens.includes(nt)));

    if (fullNameCovered) {
      scored.push({
        id: agency.id,
        tier: 4,
        matchedCount: coreNameTokens.length,
        numBonus,
      });
      continue;
    }

    // Tier 3: every distinctive query token appears in branch name or district (e.g. "Agencia Shalom Santa Ana" -> "BARRIO STA ANA CO")
    const allInNameOrDistrict =
      effectiveQuery.length > 0 &&
      effectiveQuery.every((qt) => nameOrDistrictSet.has(qt)) &&
      (effectiveQuery.some((qt) => nameSet.has(qt)) ||
        (districtParts.alpha.length > 0 &&
          districtParts.alpha.every((dt) => effectiveQuery.includes(dt))));

    if (allInNameOrDistrict) {
      scored.push({
        id: agency.id,
        tier: 3,
        matchedCount: effectiveQuery.length,
        numBonus,
      });
      continue;
    }

    // Tier 2: every distinctive query token appears in branch name/district/address
    // (e.g. "Agencia Shalom Av. Panamericana" -> "AV. PANAMERICANA S/N - ABANCAY")
    const allInAddress =
      effectiveQuery.length > 0 &&
      effectiveQuery.every((qt) => allAgencySet.has(qt)) &&
      (effectiveQuery.length >= 2 ||
        numBonus > 0 ||
        (effectiveQuery[0].length >= 5 && searchPool.length <= 15));

    if (allInAddress) {
      scored.push({
        id: agency.id,
        tier: 2,
        matchedCount: effectiveQuery.length,
        numBonus,
      });
    }
  }

  if (scored.length === 0) return null;

  scored.sort((a, b) => {
    if (b.tier !== a.tier) return b.tier - a.tier;
    if (b.numBonus !== a.numBonus) return b.numBonus - a.numBonus;
    return b.matchedCount - a.matchedCount;
  });

  const top = scored[0];
  const tied = scored.filter(
    (s) =>
      s.tier === top.tier &&
      s.numBonus === top.numBonus &&
      s.matchedCount === top.matchedCount,
  );
  return tied.length === 1 ? top.id : null;
}

/**
 * Resolves the exact Shalom destination agency ID using all available order signals:
 *  1. Explicit numeric agency ID in hint/address ("SHALOM - AGENCIA 161 - CHANCAY");
 *  2. Explicit Shalom agency hint ("SHALOM AV.PACHACUTEC WANCHAQ");
 *  3. Street / branch line scoped to city/department ("Av. Arias Aragüez N.° 836" in Tacna -> #533,
 *     "Ayacucho -Jesus Nazareno" in Ayacucho -> #438, "Agencia Shalom Bellavista" in San Martín -> #359);
 *  4. Composite city segments (most specific first) and city/province fallback.
 * Never guesses when multiple branches tie equally.
 */
export function resolveShalomAgencyId(input: ShalomDestinationInput): number | null {
  const pool = loadShalomAgencies().filter((a) => a.isDestination === true);
  if (pool.length === 0) return null;

  const departmentScope = resolveDepartmentScope(input.province, input.city);
  const deptPool = departmentScope
    ? pool.filter((a) => normalizeAgencyText(a.department) === departmentScope)
    : [];
  const scopedPool = deptPool.length > 0 ? deptPool : pool;

  // 1. Explicit numeric agency ID (Shopify / BSale structured text)
  const explicitId = extractExplicitAgencyId(
    [input.agencyHint, input.street, input.deliveryAddress],
    pool,
    departmentScope,
  );
  if (explicitId !== null) return explicitId;

  // 2. Explicit Shalom hint (e.g. "AV.PACHACUTEC WANCHAQ")
  if (input.agencyHint) {
    const fromScopedHint =
      matchShalomAgencyByBranchText(input.agencyHint, scopedPool, departmentScope) ??
      assignShalomAgencyIdInPool(input.agencyHint, scopedPool);
    if (fromScopedHint !== null) return fromScopedHint;

    const fromGlobalHint = assignShalomAgencyId(input.agencyHint);
    if (fromGlobalHint !== null) return fromGlobalHint;
  }

  // Narrow city pool inside scopedPool when city matches district or province
  const citySegments = String(input.city ?? '')
    .split(/[/,\-–—()]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const normCity = normalizeAgencyText(input.city);
  const cityMatchPool =
    normCity
      ? scopedPool.filter(
          (a) =>
            normalizeAgencyText(a.district) === normCity ||
            normalizeAgencyText(a.province) === normCity ||
            citySegments.some((seg) => {
              const ns = normalizeAgencyText(seg);
              return (
                ns.length >= 3 &&
                (normalizeAgencyText(a.district) === ns ||
                  normalizeAgencyText(a.province) === ns)
              );
            }),
        )
      : [];

  // 3. Street / branch line (BSale DIRECCION / Shopify address1) BEFORE generic city CO fallback
  if (input.street) {
    if (cityMatchPool.length > 0) {
      const fromCityStreet = matchShalomAgencyByBranchText(
        input.street,
        cityMatchPool,
        departmentScope,
      );
      if (fromCityStreet !== null) return fromCityStreet;
    }
    const fromScopedStreet = matchShalomAgencyByBranchText(
      input.street,
      scopedPool,
      departmentScope,
    );
    if (fromScopedStreet !== null) return fromScopedStreet;
  }

  // 4. Composite city segments (tail-first: e.g. "Ate-vitarte / Urb Santa Elvira" -> "Urb Santa Elvira")
  for (let i = citySegments.length - 1; i >= 0; i -= 1) {
    const seg = citySegments[i];
    if (normalizeDepartmentCandidate(seg)) continue;
    const segBranch =
      matchShalomAgencyByBranchText(seg, scopedPool, departmentScope) ??
      assignShalomAgencyIdInPool(seg, scopedPool);
    if (segBranch !== null) return segBranch;
  }

  // 5. Standard city -> province fallback (scoped first so Bellavista in San Martín never picks Callao)
  if (input.city) {
    const fromScopedCity = assignShalomAgencyIdInPool(input.city, scopedPool);
    if (fromScopedCity !== null) return fromScopedCity;
    if (!departmentScope) {
      const fromGlobalCity = assignShalomAgencyId(input.city);
      if (fromGlobalCity !== null) return fromGlobalCity;
    }
  }

  if (input.province) {
    const fromScopedProv = assignShalomAgencyIdInPool(input.province, scopedPool);
    if (fromScopedProv !== null) return fromScopedProv;
    if (!departmentScope) {
      const fromGlobalProv = assignShalomAgencyId(input.province);
      if (fromGlobalProv !== null) return fromGlobalProv;
    }
  }

  return null;
}
