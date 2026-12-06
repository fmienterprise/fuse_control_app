const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');

/**
 * El paquete se genera con un script versionado (el .zip no se versiona).
 * Debe quedar con los archivos en la raíz: Chrome no acepta un .zip, así
 * que se descomprime y se carga como carpeta; y la Chrome Web Store exige
 * exactamente ese formato.
 */
test('build-package.sh genera un zip con los archivos en la raíz', () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shalom-pkg-')), 'pkg.zip');
  execFileSync('bash', [path.join(root, 'build-package.sh'), out], { stdio: 'pipe' });

  assert.ok(fs.existsSync(out), 'el script no generó el paquete');

  const listing = execFileSync('unzip', ['-Z1', out], { encoding: 'utf8' })
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  for (const file of [
    'manifest.json',
    'background.js',
    'shared.js',
    'content.js',
    'popup.html',
    'options.html',
    'icon16.png',
    'icon48.png',
    'icon128.png',
  ]) {
    assert.ok(listing.includes(file), `el paquete no trae ${file}`);
  }
  assert.ok(
    listing.every((f) => !f.includes('/')),
    'los archivos deben ir en la raíz del paquete (sin carpetas)',
  );
});
