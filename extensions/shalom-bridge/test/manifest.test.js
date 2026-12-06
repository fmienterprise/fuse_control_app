const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

/**
 * La Chrome Web Store exige íconos (16/48/128) y un paquete que se pueda
 * cargar sin «modo desarrollador»: si falta un archivo, Chrome rechaza la
 * extensión al cargarla y el operador no puede ni instalarla.
 */
test('el manifest declara los íconos y todos existen', () => {
  const icons = { ...(manifest.icons || {}), ...((manifest.action || {}).default_icon || {}) };
  for (const size of ['16', '48', '128']) {
    assert.ok(icons[size], `falta el ícono de ${size}px`);
    const file = path.join(root, icons[size]);
    assert.ok(fs.existsSync(file), `el ícono ${icons[size]} no existe`);
    assert.ok(fs.statSync(file).size > 0, `el ícono ${icons[size]} está vacío`);
  }
});

test('el manifest declara los permisos justos (cookies de Shalom + los hosts de FUSE)', () => {
  assert.deepEqual(manifest.permissions.sort(), ['cookies', 'storage']);
  assert.ok(manifest.host_permissions.includes('https://pro.shalom.pe/*'));
  assert.ok(manifest.host_permissions.includes('https://fusecontrolapp.fuseops.app/*'));
  assert.ok(manifest.host_permissions.includes('http://localhost:3010/*'));
});

test('el paquete tiene los archivos que Chrome necesita para cargarla', () => {
  for (const file of [
    'manifest.json',
    'background.js',
    'shared.js',
    'content.js',
    'popup.html',
    'options.html',
  ]) {
    assert.ok(fs.existsSync(path.join(root, file)), `falta ${file}`);
  }
});
