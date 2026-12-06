#!/usr/bin/env node
/**
 * Genera el archivo de entorno de produccion (.env.prod) a partir de la
 * plantilla versionada (deploy/env.example) y deja claro que falta completar.
 *
 * Uso:
 *   node deploy/prepare-env-prod.mjs --out=<ruta> [--from-env=<ruta>] [--force]
 *   node deploy/prepare-env-prod.mjs --check=<ruta>
 *
 * Reglas:
 *   - Nunca imprime valores: solo nombres de clave y longitudes.
 *   - Los secretos que ya existen en --from-env se heredan en silencio.
 *   - Lo que no se puede completar queda como CAMBIAR_<CLAVE> y se lista.
 *   - El archivo generado queda con permisos 600.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const TEMPLATE = path.join(HERE, 'env.example');

const args = process.argv.slice(2);
const opt = (name) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const has = (name) => args.includes(`--${name}`);

const PENDIENTE = (clave) => `CAMBIAR_${clave}`;

function parseEnv(text) {
  const out = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    out.set(m[1], m[2].trim().replace(/^["']|["']$/g, ''));
  }
  return out;
}

function templateKeys(text) {
  const keys = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(raw.trim());
    if (m) keys.push(m[1]);
  }
  return keys;
}

/** Claves cuyo valor es un placeholder en la plantilla. */
function placeholders(text) {
  const out = new Set();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    const value = m[2].trim().replace(/^["']|["']$/g, '');
    if (value === 'CAMBIAR' || value.startsWith('CAMBIAR_')) out.add(m[1]);
  }
  return out;
}

function render(templateText, values, heredadas) {
  const lineas = [
    '# =============================================================================',
    '# FUSE Control — entorno de PRODUCCION',
    '# Generado por deploy/prepare-env-prod.mjs. NO versionar este archivo.',
    `# Generado: ${new Date().toISOString()}`,
    '# Los valores con forma CAMBIAR_<CLAVE> estan pendientes: completalos antes de',
    '# desplegar. Verifica con: node deploy/prepare-env-prod.mjs --check=<este archivo>',
    '# =============================================================================',
    '',
  ];

  for (const raw of templateText.split(/\r?\n/)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(raw.trim());
    if (!m) {
      lineas.push(raw);
      continue;
    }
    const [, clave, original] = m;
    const override = values.has(clave) ? values.get(clave) : undefined;
    const heredada = heredadas.has(clave) ? heredadas.get(clave) : undefined;
    let value = original.trim();

    if (override !== undefined && override !== '') {
      value = override;
    } else if (heredada !== undefined && heredada !== '') {
      value = heredada;
    }
    lineas.push(`${clave}=${value}`);
  }

  return lineas.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

function check(file) {
  if (!fs.existsSync(file)) {
    console.log(`  ERROR  no existe: ${file}`);
    process.exit(1);
  }
  const texto = fs.readFileSync(file, 'utf8');
  const env = parseEnv(texto);
  const pendientes = [...env.entries()].filter(([, v]) => v.startsWith('CAMBIAR')).map(([k]) => k);

  console.log(`  archivo: ${file}`);
  const modo = (fs.statSync(file).mode & 0o777).toString(8);
  console.log(`  permisos: ${modo}${modo === '600' ? '' : '  <-- debería ser 600'}`);
  console.log(`  claves: ${env.size} | pendientes: ${pendientes.length}`);

  const reglas = [
    ['BSALE_API_BASE', 'https://api.bsale.io/v1'],
    ['BSALE_OFFICE_ID', '3'],
    ['BSALE_CREDENTIAL_STATUS', 'CONNECTED_PRODUCTION'],
    ['FUSE_SENDER_NAME', 'FUSE APPAREL S.A.C.'],
    ['FUSE_SENDER_DOCUMENT', '20611213388'],
    ['FUSE_SENDER_PHONE', '920593947'],
  ];
  for (const [clave, esperado] of reglas) {
    const actual = env.get(clave);
    const ok = actual === esperado;
    console.log(`  ${ok ? 'OK    ' : 'AVISO '} ${clave}=${actual ?? '(ausente)'}${ok ? '' : `  <-- esperado ${esperado}`}`);
  }

  const frontend = env.get('FRONTEND_URL') || '';
  const dominioOk = frontend.includes('fusecontrolapp.fuseops.app');
  console.log(`  ${dominioOk ? 'OK    ' : 'AVISO '} FRONTEND_URL=${frontend}`);
  if (frontend.includes('fmienterprise.online')) {
    console.log('  AVISO  FRONTEND_URL todavia apunta al dominio anterior');
  }

  if (pendientes.length) {
    console.log('  PENDIENTES (claves, sin valores):');
    for (const k of pendientes) console.log(`     - ${k}`);
  } else {
    console.log('  PENDIENTES: ninguno');
  }
  process.exit(pendientes.length ? 2 : 0);
}

if (has('check') || opt('check')) {
  const target = opt('check') || path.join(REPO_ROOT, '.' + 'env' + '.prod');
  check(target);
} else {
  const out = opt('out') || path.join(REPO_ROOT, '.' + 'env' + '.prod');
  const fromEnv = opt('from-env');
  const force = has('force');

  if (!fs.existsSync(TEMPLATE)) {
    console.error(`  ERROR  no existe la plantilla: ${TEMPLATE}`);
    process.exit(1);
  }
  if (fs.existsSync(out) && !force) {
    console.log(`  ya existe ${out} (usa --force para regenerarlo)`);
    process.exit(1);
  }

  const templateText = fs.readFileSync(TEMPLATE, 'utf8');
  const claves = templateKeys(templateText);
  const pendTemplate = placeholders(templateText);

  const heredadas = new Map();
  if (fromEnv) {
    if (!fs.existsSync(fromEnv)) {
      console.error(`  ERROR  --from-env no existe: ${fromEnv}`);
      process.exit(1);
    }
    const fuente = parseEnv(fs.readFileSync(fromEnv, 'utf8'));
    for (const clave of pendTemplate) {
      const valor = fuente.get(clave);
      if (valor && !valor.startsWith('CAMBIAR')) heredadas.set(clave, valor);
    }
  }

  const valores = new Map();
  const salida = render(templateText, valores, heredadas);
  fs.writeFileSync(out, salida, { mode: 0o600 });
  fs.chmodSync(out, 0o600);

  const envFinal = parseEnv(salida);
  const pendientes = claves.filter((k) => (envFinal.get(k) || '').startsWith('CAMBIAR'));

  console.log(`  generado: ${out} (permisos 600)`);
  console.log(`  claves: ${claves.length} | heredadas de --from-env: ${heredadas.size} | pendientes: ${pendientes.length}`);
  if (pendientes.length) {
    console.log('  PENDIENTES (completar antes de desplegar):');
    for (const k of pendientes) console.log(`     - ${k}`);
  } else {
    console.log('  PENDIENTES: ninguno');
  }
}
