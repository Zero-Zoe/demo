// Run on a copy of public/. The repository remains directly runnable.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const PART = 921600;
const MARKERS = /<!--\s*scripts:begin\s*-->([\s\S]*?)<!--\s*scripts:end\s*-->/;
function attr(tag, key) {
  const m = tag.match(new RegExp('\\s' + key + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i'));
  return m && (m[1] ?? m[2] ?? m[3]);
}
function local(ref) { return ref && !/^(?:[a-z][\w+.-]*:|\/\/|#|\/)/i.test(ref); }
function loader(version) {
  let retries = 0;
  function run() {
    const script = document.createElement('script');
    script.src = './app.bundle.js?v=' + encodeURIComponent(version) + (retries ? '&r=' + retries : '');
    script.onerror = () => {
      script.remove();
      if (retries < 8) {
        const delay = Math.min(6000, 400 * 2 ** retries * (0.8 + Math.random() * 0.4));
        retries++;
        setTimeout(run, delay);
      } else {
        const alert = document.createElement('div');
        alert.setAttribute('role', 'alert');
        alert.style.cssText = 'position:fixed;inset:12px 12px auto;z-index:9999;background:#fff4db;color:#1e2429;padding:16px;border:2px solid #805311';
        alert.textContent = '页面脚本加载失败，请检查网络后重试。 ';
        const button = document.createElement('button');
        button.className = 'primary';
        button.textContent = '重新加载';
        button.onclick = () => location.reload();
        alert.append(button);
        document.body.prepend(alert);
        button.focus();
      }
    };
    document.head.append(script);
  }
  run();
}
function bundle(pub, shared, version) {
  const index = path.join(pub, 'index.html');
  let html = fs.readFileSync(index, 'utf8');
  if (!html.includes('KANSHAN / VERITAS · V' + version + '<')) throw Error('页脚与 package.json 的版本不一致');
  if (!MARKERS.test(html)) throw Error('缺少 scripts 标记');
  html = html.replace(MARKERS, (_, block) => {
    const sources = [];
    const rest = block.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (_, tag, content) => {
      const src = attr(tag, 'src');
      if (!src) sources.push(content);
      else {
        if (!local(src)) throw Error('只支持本地脚本 ' + src);
        const name = path.posix.normalize(src.split(/[?#]/)[0]);
        const file = name.startsWith('shared/') ? path.join(shared, name.slice(7)) : path.join(pub, name);
        sources.push(fs.readFileSync(file, 'utf8'));
      }
      return '';
    }).replace(/<!--[\s\S]*?-->/g, '').trim();
    if (!sources.length || rest) throw Error('scripts 标记内含无法打包的内容');
    fs.writeFileSync(path.join(pub, 'app.bundle.js'), sources.join('\n;\n') + '\n');
    return '<script>(' + loader.toString() + ')(' + JSON.stringify(version) + ')</script>';
  });
  html = html.replace(/<link\b[^>]*>/gi, tag => {
    const href = attr(tag, 'href');
    if (!local(href)) return tag;
    if (attr(tag, 'rel') === 'icon' && href.endsWith('.svg')) {
      const bytes = fs.readFileSync(path.join(pub, href));
      return tag.replace(href, 'data:image/svg+xml;base64,' + bytes.toString('base64'));
    }
    if (attr(tag, 'rel') !== 'stylesheet') return tag;
    const name = href.split(/[?#]/)[0];
    let css = fs.readFileSync(path.join(pub, name), 'utf8');
    css = css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (original, quote, ref) => {
      if (!local(ref)) return original;
      const resource = path.posix.join(path.posix.dirname(name), ref);
      if (resource.endsWith('.svg')) {
        const bytes = fs.readFileSync(path.join(pub, resource));
        return 'url("data:image/svg+xml;base64,' + bytes.toString('base64') + '")';
      }
      return 'url("./' + resource + '")';
    });
    const media = attr(tag, 'media');
    return '<style' + (media ? ' media="' + media + '"' : '') + '>\n' + css + '\n</style>';
  });
  html = html.replace(/(<svg\b[^>]*\sdata-inline-symbols=[^>]+>)\s*<\/svg>/gi, (_, opening) => {
    const ref = attr(opening, 'data-inline-symbols');
    if (!local(ref)) throw Error('只支持本地图标集');
    const svg = fs.readFileSync(path.join(pub, ref), 'utf8').trim();
    const inner = svg.match(/^<svg\b[^>]*>([\s\S]*)<\/svg>$/i);
    if (!inner) throw Error('无法读取图标集 ' + ref);
    return opening + inner[1] + '</svg>';
  });
  fs.writeFileSync(index, html);
  const files = {};
  function split(file) {
    if (fs.statSync(file).size <= PART) return;
    const data = fs.readFileSync(file);
    const parts = Math.ceil(data.length / PART);
    for (let i = 0; i < parts; i++) {
      fs.writeFileSync(file + '.' + String(i).padStart(3, '0'), data.subarray(i * PART, (i + 1) * PART));
    }
    files[path.relative(pub, file).split(path.sep).join('/')] = {
      size: data.length, parts, sha256: createHash('sha256').update(data).digest('hex'),
    };
    fs.unlinkSync(file);
  }
  function walk(dir, models) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (models && entry.isDirectory()) walk(file, true);
      if (entry.isFile() && (models || entry.name.endsWith('.wasm'))) split(file);
    }
  }
  walk(path.join(pub, 'models'), true);
  walk(path.join(pub, 'vendor'), false);
  fs.writeFileSync(path.join(pub, 'chunks.json'), JSON.stringify({ v: 1, files }) + '\n');
}

if (require.main === module) {
  if (process.argv.length !== 3) throw Error('Usage: node scripts/bundle.js <staged-public>');
  const pub = path.resolve(process.argv[2]);
  const app = path.join(__dirname, '..');
  if (fs.realpathSync(pub) === fs.realpathSync(path.join(app, 'public'))) throw Error('请使用暂存目录');
  bundle(pub, path.join(app, 'shared'), require('../package.json').version);
}
module.exports = { bundle };
