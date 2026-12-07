const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { bundle } = require('../scripts/bundle');

test('bundle keeps script order and nested chunks reconstruct the original bytes', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanshan-bundle-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const pub = path.join(dir, 'public'), shared = path.join(dir, 'shared');
  const write = (root, name, data) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  };
  write(pub, 'index.html', `<link href="./main.css" rel="stylesheet"><link rel='stylesheet' href='./auth.css'>
    <footer>KANSHAN / VERITAS · V0.1.7</footer><!-- scripts:begin -->
    <script src="./shared/base.js"></script><script src='./auth.js'></script><script src="./app.js"></script>
    <!-- scripts:end -->`);
  write(pub, 'main.css', 'main{display:block}');
  write(pub, 'auth.css', '.auth{display:none}');
  write(shared, 'base.js', 'base()// trailing comment');
  write(pub, 'auth.js', 'auth()');
  write(pub, 'app.js', '(app)()');
  const part = 921600;
  const bytes = Buffer.alloc(2 * part + 17, 35);
  bytes[part] = 19;
  const large = ['models/X/nested/m.onnx', 'vendor/engine.wasm'];
  for (const name of large) write(pub, name, bytes);
  for (const name of ['models/exact.json', 'vendor/glue.mjs', 'photo.gif']) write(pub, name, Buffer.alloc(name.endsWith('json') ? part : part + 1));
  assert.throws(() => bundle(pub, shared, '0.0.1'), /版本/);
  bundle(pub, shared, '0.1.7');
  const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
  assert.match(html, /<style>\s*\.auth/);
  assert.match(html, /<style>\s*main/);
  assert(!html.includes('src="./app.js"'));
  assert.match(html, /app\.bundle\.js\?v=/);
  assert.match(html, /\)\("0\.1\.7"\)/);
  assert.equal(fs.readFileSync(path.join(pub, 'app.bundle.js'), 'utf8'), 'base()// trailing comment\n;\nauth()\n;\n(app)()\n');
  const manifest = JSON.parse(fs.readFileSync(path.join(pub, 'chunks.json')));
  assert.equal(manifest.v, 1);
  assert.deepEqual(Object.keys(manifest.files).sort(), large);
  for (const name of large) {
    assert(!fs.existsSync(path.join(pub, name)));
    const chunks = ['000', '001', '002'].map(s => fs.readFileSync(path.join(pub, name + '.' + s)));
    assert.deepEqual(chunks.map(b => b.length), [part, part, 17]);
    assert(Buffer.concat(chunks).equals(bytes));
    assert.deepEqual(manifest.files[name], { size: bytes.length, parts: 3, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
});
