// 看山闻闻 v2 · 真实度搜索 —— 零依赖 Node 服务（Node >= 18）
// 路由：/api/search /api/verify /api/extras /api/votes /api/health + 静态托管（public/、shared/）。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createClient, BudgetError } = require('./lib/zhihuClient');
const { createVotesStore, validUrl, browserAgg, LIMIT } = require('./lib/votesStore');
const { createLimiter } = require('./lib/rateLimit');
const { createAuth } = require('./lib/auth');
const { version } = require('./package.json');
const extrasLib = require('./lib/extras');

const PUBLIC = path.join(__dirname, 'public');
const SHARED = path.join(__dirname, 'shared');
const CONST = { POOL_TTL: 6 * 3600e3, POOL_MAX: 100, PARTIAL_TTL: 60000, BODY_MAX: 20000, SEARCH_PER_IP: 10, Q_MAX: 60, SUFFIX: ' 亲身经历', COUNT: 10 };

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
    // 机构前缀须紧跟机构类后缀才算（避免“龙岗进化笔记”这类以地名开头的个人账号被误判）
    const famHit = fam ? (it.text.match(new RegExp(fam + '(?:出行|留学|教育|移民|集团|公司|咨询|科技|传媒|机构|平台|官方|团队)')) || [])[0] : '';
    const nameHit = name.length >= 3 && !/^(知乎用户|匿名)/.test(name) && it.text.includes(name) ? name : '';
    const self = Boolean(nameHit || famHit);
    if (self) {
      E = Math.max(0, E - 15);
      parts = [...parts, { id: 'selfpromo', label: '自我推广', contrib: -15, unit: 'pts', reason: `正文出现作者/机构名「${nameHit || famHit}」，疑似机构号软文` }];
    }
    return { ...it, E, parts, spans: a.spans, claims, rel: relevance(q, it) };
  });
}

function createApp({ client = createClient(), votes = createVotesStore(), extras = extrasLib, fetchImpl = globalThis.fetch,
  now = Date.now, trustProxy = true, oauthKeyFile, oauthBase, redirectUri } = {}) {
  const auth = createAuth({ oauthKeyFile, oauthBase, redirectUri, fetchImpl, now });
  const pools = new Map(); // q -> {t, items}
  const pending = new Map();
  const freshLimited = createLimiter(CONST.SEARCH_PER_IP, now);
  const votesLimited = createLimiter(60, now);

  function currentPool(q) {
    const pool = pools.get(q);
    if (pool && now() < pool.expires) return pool;
    pools.delete(q);
    return null;
  }

  async function buildPool(q, ip) {
    const hit = currentPool(q);
    if (hit) {
      pools.delete(q);
      pools.set(q, hit);
      return { pool: hit, cached: true };
    }
    if (pending.has(q)) return { pool: await pending.get(q), cached: true };
    if (ip && freshLimited(ip)) {
      const err = new Error('search rate limit');
      err.status = 429;
      throw err;
    }
    const job = recall(q);
    pending.set(q, job);
    try { return { pool: await job, cached: false }; } finally { pending.delete(q); }
  }

  async function recall(q) {
    const seen = new Map(), ids = new Set();
    let failures = 0, lastErr;
    for (const query of [q, q + CONST.SUFFIX]) {
      try {
        const r = await client.search('zhihu', query, { count: CONST.COUNT });
        for (const it of r.items) {
          if (seen.has(it.url) || ids.has(it.id)) continue;
          seen.set(it.url, { ...it, rank: seen.size });
          ids.add(it.id);
        }
      } catch (e) { failures++; lastErr = e; }
    }
    if (failures === 2) throw lastErr;
    const t = now();
    const pool = { t, expires: t + (failures ? CONST.PARTIAL_TTL : CONST.POOL_TTL), items: enrich([...seen.values()], q),
      verified: new Map(), verifying: new Map(), extras: new Map() };
    pools.set(q, pool);
    if (pools.size > CONST.POOL_MAX) pools.delete(pools.keys().next().value);
    return pool;
  }

  async function verify(q, id, ip) {
    const { pool } = await buildPool(q, ip);
    const target = pool.items.find((x) => x.id === id);
    if (!target) return null;
    if (pool.verified.has(id) || pool.verifying.has(id)) {
      const hit = pool.verified.get(id) || await pool.verifying.get(id);
      return { ...hit, cached: true, evidence: { ...hit.evidence, cached: true, calls: 0 } };
    }
    const job = verifyTarget(pool, target, q);
    pool.verifying.set(id, job);
    try { return await job; } finally { pool.verifying.delete(id); }
  }

  async function verifyTarget(pool, target, q) {
    const id = target.id;
    const claim = target.claims[0];
    let calls = 0, degraded = false;
    const fresh = [];
    if (claim) {
      const qs = Claims.buildQueries(claim, q) || {};
      for (const [engine, query] of [['zhihu', qs.zhihu], ['global', qs.global]]) {
        if (!query) continue;
        try { const r = await client.search(engine, query, { count: CONST.COUNT }); if (!r.cached) calls++; fresh.push(...r.items); } catch { degraded = true; /* 退化为召回池互证，下次可以重试 */ }
      }
    }
    const byUrl = new Map();
    for (const c of [...pool.items.filter((x) => x.id !== id), ...fresh]) {
      if (!byUrl.has(c.url)) byUrl.set(c.url, c);
    }
    const candidates = [...byUrl.values()].map((c) => ({ ...c, engine: pool.items.some((p) => p.url === c.url) ? 'pool' : c.engine }));
    const evidence = Corroborate.corroborate(target, target.claims || [], candidates, {
      filterIndependent: Independence.filterIndependent, analyze: Signals.analyze, question: q,
    });
    evidence.calls = calls;
    evidence.cached = !degraded && calls === 0;
    const payload = { id, evidence, sources: candidates.length };
    if (!degraded) pool.verified.set(id, payload);
    return payload;
  }

  const send = (res, code, body, type = 'application/json; charset=utf-8', extra = {}) => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  function readBody(req) {
    return new Promise((resolve) => {
      let size = 0;
      const chunks = [];
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size <= CONST.BODY_MAX) chunks.push(chunk);
        else { chunks.length = 0; resolve({ status: 413 }); }
      });
      req.on('end', () => {
        if (size > CONST.BODY_MAX) return;
        try { resolve({ value: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); }
        catch { resolve({ status: 400 }); }
      });
      req.on('error', () => resolve({ status: 400 }));
    });
  }

  async function serveStatic(req, res, p) {
    if (p === '/') p = '/index.html';
    const shared = p.startsWith('/shared/');
    const root = shared ? SHARED : PUBLIC;
    let handle;
    try {
      const file = await fs.promises.realpath(path.join(root, shared ? p.slice(7) : p));
      if (!file.startsWith(root + path.sep)) return send(res, 403, 'forbidden', 'text/plain');
      handle = await fs.promises.open(file, 'r');
      const st = await handle.stat();
      if (!st.isFile()) return send(res, 404, 'not found', 'text/plain');
      const long = /^\/(vendor|models)\//.test(p);
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Content-Length': st.size, 'X-Content-Type-Options': 'nosniff',
        'Cache-Control': long ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      if (req.method === 'HEAD') return res.end();
      const stream = handle.createReadStream();
      handle = null; // createReadStream 持有并关闭文件描述符
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      if (res.destroyed) stream.destroy(); else stream.pipe(res);
    } catch {
      if (res.headersSent) res.destroy(); else send(res, 404, 'not found', 'text/plain');
    } finally { if (handle) await handle.close(); }
  }

  function apiError(res, e) {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    const limited = e instanceof BudgetError || e?.status === 429 || e?.code === 30001;
    console.error('[api error]', limited ? 'rate limit' : 'request failed');
    if (limited) return send(res, 429, { error: '请求频率或额度已达上限，请稍后再试。', degrade: 'pool-only' });
    send(res, 502, { error: '知乎搜索暂时不可用，请稍后再试。' });
  }

  async function handler(req, res) {
    try {
      if (req.url.startsWith('/auth/')) res.setHeader('Referrer-Policy', 'no-referrer');
      let u, pathname;
      try {
        if (!req.url.startsWith('/') || req.url.startsWith('//')) throw new Error();
        pathname = decodeURIComponent(req.url.split('?')[0]);
        u = new URL(req.url, 'http://localhost');
      } catch { return send(res, 400, { error: '请求地址无效' }); }
      if (pathname.includes('\\') || pathname.includes('\0') || pathname.split('/').some((part) => part.startsWith('.') && part !== '.'))
        return send(res, 403, 'forbidden', 'text/plain');
      const route = u.pathname;
      if (route.startsWith('/auth/') || (route === '/' && (u.searchParams.has('authorization_code') || u.searchParams.has('code')))) {
        res.setHeader('Referrer-Policy', 'no-referrer');
        return await auth.handle(req, res, u, send);
      }
      const routes = ['/api/config', '/api/health', '/api/search', '/api/verify', '/api/extras', '/api/votes'];
      if (route.startsWith('/api/') && !routes.includes(route)) return send(res, 404, { error: 'not found' });
      const methods = route === '/api/votes' ? ['GET', 'HEAD', 'POST', 'OPTIONS'] : ['GET', 'HEAD', 'OPTIONS'];
      const allow = { Allow: methods.join(', ') };
      if (req.method === 'OPTIONS') return send(res, 204, '', 'text/plain', allow);
      if (!methods.includes(req.method)) return send(res, 405, { error: '请求方法不支持' }, undefined, allow);
      const gated = ['/api/search', '/api/verify', '/api/extras'].includes(route) || (route === '/api/votes' && req.method === 'POST');
      const user = gated && auth.session(req);
      if (gated && auth.settings.required && !user) return send(res, 401, { error: { code: 'LOGIN_REQUIRED' } });
      const ip = (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim()) || req.socket.remoteAddress;
      const q = (u.searchParams.get('q') || '').trim();
      if (['/api/search', '/api/verify', '/api/extras'].includes(route) && (!q || [...q].length > CONST.Q_MAX))
        return send(res, 400, { error: '请输入 1–60 字的问题' });
      const id = (u.searchParams.get('id') || '').trim();
      switch (route) {
        case '/api/config': return send(res, 200, { auth: auth.settings, version });
        case '/api/health': return send(res, 200, { ok: true, version, credential: client.hasCredential(), budget: client.budget() });
        case '/api/search': {
          if (!client.hasCredential()) return send(res, 503, { error: '未配置知乎开放平台凭证', degrade: 'snapshot' });
          const { pool, cached } = await buildPool(q, ip);
          return send(res, 200, { query: q, items: pool.items, budget: client.budget(), cached });
        }
        case '/api/verify': {
          if (!id) return send(res, 400, { error: '缺少参数 q 或 id' });
          if (!client.hasCredential()) return send(res, 503, { error: '未配置知乎开放平台凭证', degrade: 'snapshot' });
          const out = await verify(q, id, ip);
          if (!out) return send(res, 404, { error: '未找到该回答' });
          return send(res, 200, { id, evidence: out.evidence, budget: client.budget() });
        }
        case '/api/extras': {
          if (!id) return send(res, 400, { error: '缺少参数 id' });
          const pool = currentPool(q);
          const target = pool?.items.find((x) => x.id === id);
          const empty = { papers: [], firstSeen: null };
          if (!target) return send(res, 200, empty);
          try {
            let entry = pool.extras.get(id);
            if (!entry || now() >= entry.expires) {
              const fact = target.claims.find((c) => c.type === 'fact');
              const query = fact ? Claims.buildQueries(fact, q).zhihu || q : '';
              entry = { expires: Infinity, job: extras.getExtras({ query, url: target.url, fetchImpl }) };
              pool.extras.set(id, entry);
            }
            const result = await entry.job;
            if (entry.expires === Infinity) entry.expires = now() + (result.firstSeen && result.papers.length ? CONST.POOL_TTL : CONST.PARTIAL_TTL);
            return send(res, 200, result);
          } catch { pool.extras.delete(id); return send(res, 200, empty); }
        }
        case '/api/votes': {
          if (req.method === 'POST') {
            if (votesLimited(ip)) return send(res, 429, { ok: false, error: '操作太频繁，请稍后再试' });
            if (Number(req.headers['content-length']) > CONST.BODY_MAX) {
              req.resume();
              return send(res, 413, { ok: false, error: '请求体过大' });
            }
            const { value: body, status } = await readBody(req);
            if (status === 413) return send(res, 413, { ok: false, error: '请求体过大' });
            if (!body) return send(res, 400, { ok: false, error: '请求体不是合法 JSON' });
            // 存储以 URL / cid 为一条投票的主键。登录后使用签名会话里的 sub，
            // 同一账号在不同浏览器更新同一票；忽略客户端自报的账号标识。
            const vote = user && typeof body === 'object' && !Array.isArray(body)
              ? { ...body, sub: user.sub, cid: user.sub } : body;
            const r = votes.add(vote);
            return send(res, r.ok ? 200 : r.status, r.ok ? r : { ok: false, error: r.error });
          }
          const urls = (u.searchParams.get('urls') || '').split(',').map((s) => s.trim()).filter(Boolean);
          if (urls.length > LIMIT.maxUrls || !urls.every(validUrl)) return send(res, 400, { ok: false, error: '查询地址不合法' });
          const aggs = votes.aggs(urls);
          const agg = Object.fromEntries(Object.entries(aggs).map(([url, a]) => [url, browserAgg(a)]));
          return send(res, 200, { ok: true, aggs, agg });
        }
        default:
          return await serveStatic(req, res, pathname);
      }
    } catch (e) { apiError(res, e); }
  }

  return { server: http.createServer(handler), buildPool, verify };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT || 3000);
  if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) {
    console.error('PORT 必须是 0–65535 的整数');
    process.exitCode = 1;
  } else {
    const client = createClient();
    const { server } = createApp({ client });
    server.on('error', () => { console.error('服务监听失败'); process.exitCode = 1; });
    server.listen(PORT, () => console.log(`看山闻闻 v2 running on http://localhost:${server.address().port} (credential: ${client.hasCredential() ? 'configured' : 'missing'})`));
  }
}

module.exports = { createApp, relevance, enrich, CONST };
