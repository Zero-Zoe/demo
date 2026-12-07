// 看山闻闻 v2 · 真实度搜索 —— 零依赖 Node 服务（Node >= 18）
// 路由：/api/search /api/verify /api/extras /api/votes /api/health + 静态托管（public/、shared/）。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createClient, BudgetError } = require('./lib/zhihuClient');
const { createVotesStore } = require('./lib/votesStore');
const extrasLib = require('./lib/extras');

const PUBLIC = path.join(__dirname, 'public');
const SHARED = path.join(__dirname, 'shared');
const CONST = { POOL_TTL: 6 * 3600e3, POOL_MAX: 100, SEARCH_PER_IP: 10, Q_MAX: 60, SUFFIX: ' 亲身经历', COUNT: 10 };

// ---- 依赖 shared 模块（并行开发中）：缺失时用最小桩兜底，保证服务可启动 ----
const tryReq = (p) => { try { return require(p); } catch { return null; } };
const Signals = tryReq('./public/signals.js') || { analyze: () => ({ score: 0, parts: [], spans: [] }) };
const Claims = tryReq('./shared/claims.js') || { extractClaims: () => [], buildQueries: (c, q) => ({ zhihu: q, global: q }) };
const Independence = tryReq('./shared/independence.js') || { filterIndependent: (t, c) => ({ kept: c, excluded: [], clusters: [] }) };
const Corroborate = tryReq('./shared/corroborate.js') || {
  corroborate: (answer) => ({ answerId: answer.id, claims: [], independentCount: 0, excluded: [] }),
};

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream', '.png': 'image/png', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8', '.glb': 'model/gltf-binary',
};

// rel：问题二元字组在标题+正文中的覆盖率（自 v1 app.js 迁移）
function relevance(q, it) {
  const g = (t) => { const out = new Set(); t = t.replace(/[\s，。？！?、]/g, ''); for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2)); return out; };
  const qg = g(q.replace(/(是什么体验|怎么样了?|值得吗|要注意什么|之后|吗|呢)/g, ''));
  if (!qg.size) return 1;
  const cover = (doc) => { let hit = 0; qg.forEach((x) => { if (doc.includes(x)) hit++; }); return hit / qg.size; };
  return +(0.6 * cover(it.title) + 0.4 * cover(it.text)).toFixed(3);
}

function enrich(items, q) {
  const pool = items.map((it) => it.text);
  return items.map((it) => {
    const a = Signals.analyze(it.text);
    let claims = [];
    try { claims = Claims.extractClaims(it.text, { question: q, pool }) || []; } catch { /* 桩/异常时无断言 */ }
    // 自我推广：作者名（或机构前缀）出现在正文里，如“作为深耕粤港澳出行领域的臻为出行……”
    let E = a.score, parts = a.parts;
    const fam = Independence.accountFamily ? Independence.accountFamily(it.author) : '';
    const name = String(it.author || '');
    const self = (name.length >= 2 && !/^(知乎用户|匿名)/.test(name) && it.text.includes(name)) || (fam && it.text.includes(fam));
    if (self) {
      E = Math.max(0, E - 15);
      parts = [...parts, { id: 'selfpromo', label: '自我推广', contrib: -15, unit: 'pts', reason: `正文出现作者/机构名「${fam || name}」，疑似机构号软文` }];
    }
    return { ...it, E, parts, spans: a.spans, claims, rel: relevance(q, it) };
  });
}

function createApp({ client = createClient(), votes = createVotesStore(), extras = extrasLib, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const pools = new Map(); // q -> {t, items}
  const verifyCache = new Map(); // q|id -> payload
  const searchHits = new Map(); // ip -> timestamps

  const freshLimited = (ip) => {
    const t = now();
    const arr = (searchHits.get(ip) || []).filter((x) => t - x < 60000);
    arr.push(t); searchHits.set(ip, arr);
    return arr.length > CONST.SEARCH_PER_IP;
  };

  async function buildPool(q) {
    const hit = pools.get(q);
    if (hit && now() - hit.t < CONST.POOL_TTL) return { pool: hit, cached: true };
    const seen = new Map();
    let failures = 0, lastErr;
    for (const query of [q, q + CONST.SUFFIX]) {
      try {
        const r = await client.search('zhihu', query, { count: CONST.COUNT });
        for (const it of r.items) if (!seen.has(it.url)) seen.set(it.url, { ...it, rank: seen.size });
      } catch (e) { failures++; lastErr = e; }
    }
    if (failures === 2) throw lastErr;
    const pool = { t: now(), items: enrich([...seen.values()], q) };
    pools.set(q, pool);
    if (pools.size > CONST.POOL_MAX) pools.delete(pools.keys().next().value);
    return { pool, cached: false };
  }

  // 主题词：出现在问题里、或出现在召回池 ≥60% 条目中的锚点（如搜“深港通勤”时的“深圳”“香港”）
  function topicWordsOf(q, items) {
    const words = new Set();
    const qa = Claims.anchorsOf(q) || {};
    for (const k of ['place', 'org', 'event']) for (const w of qa[k] || []) words.add(String(w));
    const count = new Map();
    for (const it of items) {
      const a = Claims.anchorsOf(it.text || '') || {};
      for (const w of new Set([...(a.place || []), ...(a.org || []), ...(a.event || [])].map(String))) count.set(w, (count.get(w) || 0) + 1);
    }
    for (const [w, n] of count) if (n >= 0.6 * items.length) words.add(w);
    for (const w of ['深圳', '香港']) if (q.includes(w.slice(0, 1)) && q.includes('港')) words.add(w);
    return [...words];
  }

  async function verify(q, id) {
    const key = q + '|' + id;
    if (verifyCache.has(key)) return { ...verifyCache.get(key), cached: true };
    const { pool } = await buildPool(q); // 召回池丢失时自动重建
    const target = pool.items.find((x) => x.id === id);
    if (!target) return null;
    const claim = target.claims[0];
    let calls = 0;
    const fresh = [];
    if (claim) {
      const qs = Claims.buildQueries(claim, q) || {};
      for (const [engine, query] of [['zhihu', qs.zhihu], ['global', qs.global]]) {
        if (!query) continue;
        try { const r = await client.search(engine, query, { count: CONST.COUNT }); if (!r.cached) calls++; fresh.push(...r.items); } catch { /* 预算/限流：退化为召回池互证 */ }
      }
    }
    const byUrl = new Map();
    for (const c of [...pool.items.filter((x) => x.id !== id), ...fresh]) {
      if (c.url !== target.url && !byUrl.has(c.url)) byUrl.set(c.url, c);
    }
    const candidates = [...byUrl.values()].map((c) => ({ ...c, engine: pool.items.some((p) => p.url === c.url) ? 'pool' : c.engine }));
    const evidence = Corroborate.corroborate(target, target.claims || [], candidates, {
      filterIndependent: Independence.filterIndependent, analyze: Signals.analyze, question: q,
      topicWords: topicWordsOf(q, pool.items),
    });
    evidence.calls = calls;
    evidence.cached = calls === 0;
    const payload = { id, evidence, sources: candidates.length };
    verifyCache.set(key, payload);
    if (verifyCache.size > 500) verifyCache.delete(verifyCache.keys().next().value);
    return payload;
  }

  const send = (res, code, body, type = 'application/json; charset=utf-8', extra = {}) => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const readBody = (req) => new Promise((resolve) => {
    let s = '';
    req.on('data', (c) => { s += c; if (s.length > 20000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(s || '{}')); } catch { resolve(null); } });
    req.on('error', () => resolve(null));
  });

  function serveStatic(res, pathname) {
    let p;
    try { p = decodeURIComponent(pathname); } catch { return send(res, 400, 'bad request', 'text/plain'); }
    if (p === '/') p = '/index.html';
    let root = PUBLIC, rel = p;
    if (p.startsWith('/shared/')) { root = SHARED; rel = p.slice(7); }
    const file = path.normalize(path.join(root, rel));
    if (!file.startsWith(root + path.sep)) return send(res, 403, 'forbidden', 'text/plain');
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return send(res, 404, 'not found', 'text/plain; charset=utf-8');
      const long = /^\/(vendor|models)\//.test(p);
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Content-Length': st.size, 'X-Content-Type-Options': 'nosniff',
        'Cache-Control': long ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      fs.createReadStream(file).pipe(res);
    });
  }

  function apiError(res, e) {
    console.error('[api error]', e.name || '', e.status || '', e.code || '', String(e.message).replace(/Bearer\s+\S+/g, 'Bearer ***')); // 不记录凭证
    if (e instanceof BudgetError || e.status === 429 || e.code === 30001 || /quota|额度/i.test(e.message || '')) {
      return send(res, 429, { error: '今日知乎开放平台额度或频率已达上限，请稍后再试。', degrade: 'pool-only' });
    }
    send(res, 502, { error: '知乎搜索暂时不可用，请稍后再试。' });
  }

  async function handler(req, res) {
    const u = new URL(req.url, 'http://x');
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const q = (u.searchParams.get('q') || '').trim().slice(0, CONST.Q_MAX);
    try {
      switch (u.pathname) {
        case '/api/health': return send(res, 200, { ok: true, credential: client.hasCredential(), budget: client.budget() });
        case '/api/search': {
          if (!q) return send(res, 400, { error: '请输入一个问题' });
          if (!client.hasCredential()) return send(res, 503, { error: '未配置知乎开放平台凭证', degrade: 'snapshot' });
          const hit = pools.get(q);
          const isFresh = !(hit && now() - hit.t < CONST.POOL_TTL);
          if (isFresh && freshLimited(ip)) return send(res, 429, { error: '刘看山闻得太快啦，请一分钟后再试。', degrade: 'pool-only' });
          const { pool, cached } = await buildPool(q);
          return send(res, 200, { query: q, items: pool.items, budget: client.budget(), cached });
        }
        case '/api/verify': {
          const id = u.searchParams.get('id') || '';
          if (!q || !id) return send(res, 400, { error: '缺少参数 q 或 id' });
          if (!client.hasCredential()) return send(res, 503, { error: '未配置知乎开放平台凭证', degrade: 'snapshot' });
          const out = await verify(q, id);
          if (!out) return send(res, 404, { error: '未找到该回答' });
          return send(res, 200, { id, evidence: out.evidence, budget: client.budget() });
        }
        case '/api/extras': {
          const id = u.searchParams.get('id') || '';
          const target = pools.get(q)?.items.find((x) => x.id === id);
          const claim = target?.claims?.[0];
          const query = claim ? (Claims.buildQueries(claim, q) || {}).zhihu || q : q;
          return send(res, 200, await extras.getExtras({ query, url: target?.url, fetchImpl }));
        }
        case '/api/votes': {
          if (req.method === 'POST') {
            const body = await readBody(req);
            if (!body) return send(res, 400, { ok: false, error: '请求体不是合法 JSON' });
            const r = votes.add(body);
            return send(res, r.ok ? 200 : r.status, r.ok ? r : { ok: false, error: r.error });
          }
          const urls = (u.searchParams.get('urls') || '').split(',').map((s) => s.trim()).filter(Boolean);
          return send(res, 200, { ok: true, aggs: votes.aggs(urls) });
        }
        default:
          if (u.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' });
          return serveStatic(res, u.pathname);
      }
    } catch (e) { apiError(res, e); }
  }

  return { server: http.createServer(handler), buildPool, verify };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 3000;
  const client = createClient();
  const { server } = createApp({ client });
  server.listen(PORT, () => console.log(`看山闻闻 v2 running on http://localhost:${PORT} (credential: ${client.hasCredential() ? 'configured' : 'missing'})`));
}

module.exports = { createApp, relevance, enrich, CONST };
