import { PrismaClient, Role, MatchStatus } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

const prisma = new PrismaClient();

// Hash seguro simple SHA-256 para seed (en NestJS Auth se usa Argon2id)
function hashSha256(password: string): string {
  return crypto.createHash('sha256').update(password).digest('hex');
}

/**
 * Ubicación del archivo con las equivalencias reales Shopify ↔ BSale.
 * Orden de búsqueda:
 * 1. SEED_VARIANT_MAP_PATH (variable de entorno, para casos puntuales).
 * 2. prisma/data/shopify-bsale-map.json, dentro del repositorio.
 * No hay rutas absolutas a máquinas locales: el archivo va versionado para que
 * el seed funcione igual en desarrollo, en el servidor y en el contenedor.
 * La búsqueda sube desde el directorio de trabajo porque el seed se ejecuta
 * como módulo ES (donde `__dirname` no existe).
 */
function resolveVariantMapPath(): string {
  const fromEnv = process.env.SEED_VARIANT_MAP_PATH;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  const relative = path.join('prisma', 'data', 'shopify-bsale-map.json');
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, relative);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // Último recurso: la ruta conventional desde la raíz del repositorio.
  return path.join(process.cwd(), relative);
}

async function main() {
  console.log('--- Iniciando Sembrado de FUSE Control App (PostgreSQL) ---');

  // 1. Usuarios del Sistema y Roles RBAC
  console.log('1. Creando usuarios iniciales con matriz RBAC...');
  const users = [
    {
      email: 'farid@fmienterprise.com',
      fullName: 'Farid (FMI Enterprise)',
      role: Role.Sa,
      passwordHash: hashSha256('FmiAdmin2026!'),
      stepUpPinHash: hashSha256('948210'),
    },
    {
      email: 'samir@fuseapprl.com',
      fullName: 'Samir (Dirección FUSE)',
      role: Role.Ow,
      passwordHash: hashSha256('FuseSamir2026!'),
      stepUpPinHash: hashSha256('123456'),
    },
    {
      email: 'almacen@fuseapprl.com',
      fullName: 'Operador Almacén Lima Norte',
      role: Role.Op,
      passwordHash: hashSha256('FuseAlmacen2026!'),
      stepUpPinHash: null,
    },
    {
      email: 'catalogo@fuseapprl.com',
      fullName: 'Operador Catálogo y Marketing',
      role: Role.Cat,
      passwordHash: hashSha256('FuseCatalogo2026!'),
      stepUpPinHash: null,
    },
  ];

  for (const u of users) {
    await prisma.user.upsert({
      where: { email: u.email },
      update: {
        fullName: u.fullName,
        role: u.role,
        passwordHash: u.passwordHash,
        stepUpPinHash: u.stepUpPinHash,
      },
      create: u,
    });
  }
  console.log('✓ 4 usuarios iniciales registrados.');

  // 2. Importación de las 214 Equivalencias reales de la ASUS
  // El archivo de equivalencias va en el repositorio (prisma/data/), para que
  // el seed funcione igual en el servidor y no dependa de una ruta local.
  // Si se usa otro archivo, se indica con SEED_VARIANT_MAP_PATH.
  const mapPath = resolveVariantMapPath();
  if (!fs.existsSync(mapPath)) {
    // Falla a propósito: una base sin equivalencias significa un catálogo sin
    // homologar, y eso no puede pasar en silencio durante un despliegue.
    console.error(
      `[ERROR] No se encontró el archivo de equivalencias en ${mapPath}. ` +
        `Sin él la base queda sin catálogo homologado. ` +
        `Revisa prisma/data/shopify-bsale-map.json o define SEED_VARIANT_MAP_PATH.`,
    );
    process.exit(1);
  }

  console.log('2. Leyendo shopify-bsale-map.json...');
  const rawMap = JSON.parse(fs.readFileSync(mapPath, 'utf-8'));
  const mappings = rawMap.mappings || {};
  const entries = Object.values(mappings) as any[];

  console.log(`Detectadas ${entries.length} equivalencias en el archivo.`);

  // Identificar los 45 grupos compartidos (bsaleVariantId que aparece más de 1 vez)
  const variantCounts = new Map<number, any[]>();
  for (const entry of entries) {
    const vid = entry.bsaleVariantId;
    if (!variantCounts.has(vid)) {
      variantCounts.set(vid, []);
    }
    variantCounts.get(vid)!.push(entry);
  }

  const sharedGroups = Array.from(variantCounts.entries()).filter(([_, list]) => list.length > 1);
  console.log(`Identificados ${sharedGroups.length} grupos de variantes compartidas (esperado ~45).`);

  // Crear o actualizar SharedStockGroups
  const groupMap = new Map<number, string>(); // bsaleVariantId -> sharedGroupId
  for (const [vid, items] of sharedGroups) {
    const first = items[0];
    const group = await prisma.sharedStockGroup.upsert({
      where: { bsaleVariantId: vid },
      update: {
        memberCount: items.length,
        bsaleProductId: first.bsaleProductId,
        bsaleSku: String(first.bsaleSku),
      },
      create: {
        bsaleVariantId: vid,
        bsaleProductId: first.bsaleProductId,
        bsaleSku: String(first.bsaleSku),
        memberCount: items.length,
        allocationStrategy: 'CONSERVATIVE_CAP',
      },
    });
    groupMap.set(vid, group.id);
  }

  // Insertar cada VariantMapping
  let count = 0;
  for (const entry of entries) {
    const vid = entry.bsaleVariantId;
    const sharedGroupId = groupMap.get(vid) || null;

    await prisma.variantMapping.upsert({
      where: { shopifyVariantId: String(entry.shopifyVariantId) },
      update: {
        bsaleProductId: entry.bsaleProductId,
        bsaleVariantId: entry.bsaleVariantId,
        bsaleSku: String(entry.bsaleSku || ''),
        productName: entry.productName || 'Prenda FUSE',
        size: entry.size || 'STD',
        matchStatus: MatchStatus.MATCH_CONFIRMADO,
        sharedGroupId: sharedGroupId,
        verifiedAt: entry.verifiedAtUtc ? new Date(entry.verifiedAtUtc) : null,
      },
      create: {
        shopifyVariantId: String(entry.shopifyVariantId),
        shopifyProductId: entry.shopifyProductId ? String(entry.shopifyProductId) : null,
        shopifySku: entry.shopifySku ? String(entry.shopifySku) : null,
        bsaleProductId: entry.bsaleProductId,
        bsaleVariantId: entry.bsaleVariantId,
        bsaleSku: String(entry.bsaleSku || ''),
        productName: entry.productName || 'Prenda FUSE',
        size: entry.size || 'STD',
        matchStatus: MatchStatus.MATCH_CONFIRMADO,
        sharedGroupId: sharedGroupId,
        verifiedAt: entry.verifiedAtUtc ? new Date(entry.verifiedAtUtc) : null,
      },
    });
    count++;
  }

  console.log(`✓ ${count} equivalencias sembradas en PostgreSQL (214 variantes base).`);
  console.log('--- Sembrado de Base de Datos Completado con Éxito ---');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
