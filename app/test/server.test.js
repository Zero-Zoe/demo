// K1 测试：注入假 fetch（读离线样例），不访问网络、不需要真实凭证
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createClient, BudgetError, stripUtm } = require('../lib/zhihuClient');
const { createVotesStore } = require('../lib/votesStore');
const { createApp } = require('../server');

const S = path.join(__dirname, '..', '..', 'research', 'sources', 'samples');
const load = (f) => JSON.parse(fs.readFileSync(path.join(S, f), 'utf8'));
const QUERIES = fs.readFileSync(path.join(S, 'queries.txt'), 'utf8').trim().split('\n').map((l) => l.replace(/^\d+\s+/, ''));
const SECRET = 'offline-fixture';

// 假上游：按 endpoint + 查询词匹配样例；记录调用时间
function fakeFetch(log = [], opts = {}) {
  let rateLeft = opts.rateFails || 0;
  return async (url, init) => {
    const u = new URL(url);
    log.push({ t: Date.now(), path: u.pathname, q: u.searchParams.get('Query'), auth: init.headers.Authorization });
    if (rateLeft > 0) { rateLeft--; return { ok: true, status: 200, json: async () => ({ Code: 30001, Message: 'rate limit' }) }; }
    const q = u.searchParams.get('Query');
    const idx = Math.max(0, QUERIES.findIndex((x) => q.startsWith(x)));
    const f = u.pathname.endsWith('global_search') ? `g${idx + 1}.json` : `z${idx + 1}-${q.includes('亲身经历') ? 'b' : 'a'}.json`;
    return { ok: true, status: 200, json: async () => load(f) };
  };
}

(async () => {
  // 1. Item 转换
  assert.strictEqual(stripUtm('https://zhuanlan.zhihu.com/p/1?utm_source=x&a=1'), 'https://zhuanlan.zhihu.com/p/1?a=1');
  const log = [];
  const c = createClient({ secret: SECRET, fetchImpl: fakeFetch(log), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });
  const r1 = await c.search('zhihu', QUERIES[0]);
  assert.ok(r1.items.length >= 5 && !r1.cached);
  const it = r1.items[0];
  for (const k of ['id', 'engine', 'url', 'host', 'title', 'author', 'contentType', 'text', 'votes', 'editTime', 'authority', 'rank']) assert.ok(k in it, k);
  assert.ok(!/ - 知乎$/.test(it.title) && !it.url.includes('utm_') && it.host.includes('zhihu'));
  assert.strictEqual(it.engine, 'zhihu');

  // 2. 缓存：同参数不再上游调用
  const n = log.length;
  const r2 = await c.search('zhihu', QUERIES[0]);
  assert.ok(r2.cached && log.length === n);
  assert.strictEqual(c.budget().zhihu.used, 1);

  // 3. 串行 + 间隔 ≥300ms（并发发起 3 个不同查询）
  const log3 = [];
  const c3 = createClient({ secret: SECRET, fetchImpl: fakeFetch(log3) });
  await Promise.all([c3.search('zhihu', QUERIES[0] + 'a'), c3.search('global', QUERIES[1]), c3.search('zhihu', QUERIES[2])]);
  assert.strictEqual(log3.length, 3);
  for (let i = 1; i < 3; i++) assert.ok(log3[i].t - log3[i - 1].t >= 290, `gap ${log3[i].t - log3[i - 1].t}`);
  assert.ok(log3.every((x) => x.auth === `Bearer ${SECRET}`));

  // 4. 30001 退避重试 1 次
  const log4 = [];
  const c4 = createClient({ secret: SECRET, fetchImpl: fakeFetch(log4, { rateFails: 1 }) });
  const t0 = Date.now();
  const r4 = await c4.search('zhihu', QUERIES[3]);
  assert.ok(r4.items.length > 0 && log4.length === 2 && Date.now() - t0 >= 790);
  const c4b = createClient({ secret: SECRET, fetchImpl: fakeFetch([], { rateFails: 5 }) });
  await assert.rejects(c4b.search('zhihu', QUERIES[3]), (e) => e.code === 30001);

  // 5. BudgetError
  const c5 = createClient({ secret: SECRET, fetchImpl: fakeFetch(), limits: { zhihu: 1 } });
  await c5.search('zhihu', QUERIES[0]);
  await assert.rejects(c5.search('zhihu', QUERIES[1]), BudgetError);
  await c5.search('global', QUERIES[1]); // 另一引擎不受影响

  // 6. 路由
  const dir = fs.mkdtempSync(path.join(__dirname, 'votes-'));
  process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  const votes = createVotesStore({ file: path.join(dir, 'votes.json') });
  const lg = [];
  const { server } = createApp({ client: createClient({ secret: SECRET, fetchImpl: fakeFetch(lg) }), votes, extras: { getExtras: async () => ({ papers: [], firstSeen: null }) } });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (p, o) => { const r = await fetch(base + p, o); const t = await r.text(); return { r, t, j: (() => { try { return JSON.parse(t); } catch { return null; } })() }; };

  const h = await get('/api/health');
  assert.ok(h.j.ok && h.j.credential === true && h.j.budget && !h.t.includes(SECRET));

  const s = await get('/api/search?q=' + encodeURIComponent(QUERIES[0]));
  assert.strictEqual(s.r.status, 200, s.t.slice(0, 200));
  assert.ok(s.j.items.length >= 8, 'items ' + s.j.items.length);
  const urls = s.j.items.map((x) => x.url);
  assert.strictEqual(new Set(urls).size, urls.length, '去重');
  for (const k of ['E', 'parts', 'spans', 'claims', 'rel']) assert.ok(k in s.j.items[0], k);
  assert.ok(!s.t.includes(SECRET));
  const calls = lg.length;
  const s2 = await get('/api/search?q=' + encodeURIComponent(QUERIES[0]));
  assert.ok(s2.j.cached && lg.length === calls);

  const v = await get(`/api/verify?q=${encodeURIComponent(QUERIES[0])}&id=${encodeURIComponent(s.j.items[0].id)}`);
  assert.strictEqual(v.r.status, 200, v.t.slice(0, 200));
  assert.ok(v.j.evidence && v.j.budget && !v.t.includes(SECRET));
  assert.strictEqual((await get(`/api/verify?q=${encodeURIComponent(QUERIES[0])}&id=nope`)).r.status, 404);
  const ex = await get(`/api/extras?q=${encodeURIComponent(QUERIES[0])}&id=x`);
  assert.deepStrictEqual(Object.keys(ex.j).sort(), ['firstSeen', 'papers']);

  // 投票 + 限流
  const vp = await get('/api/votes', { method: 'POST', body: JSON.stringify({ url: 'https://z/1', stance: 'agree', reason: '证据扎实', quotes: ['a'], comment: 'ok', cid: 'c1' }) });
  assert.ok(vp.j.ok && vp.j.agg.agree === 1);
  assert.strictEqual((await get('/api/votes?urls=https://z/1')).j.aggs['https://z/1'].reasons['证据扎实'], 1);
  assert.strictEqual((await get('/api/votes', { method: 'POST', body: '{bad' })).r.status, 400);
  let last;
  for (let i = 0; i < 21; i++) last = await get('/api/votes', { method: 'POST', body: JSON.stringify({ url: 'https://z/2', stance: 'disagree', reason: '反对观点', cid: 'spam' }) });
  assert.strictEqual(last.r.status, 429);

  // 静态：MIME、遍历防护
  assert.ok((await get('/')).r.headers.get('content-type').includes('text/html'));
  assert.strictEqual((await get('/signals.js')).r.headers.get('content-type').split(';')[0], 'text/javascript');
  assert.strictEqual((await get('/api/nope')).r.status, 404);
  assert.ok([403, 404].includes((await get('/..%2fserver.js')).r.status));
  const raw = await new Promise((res) => http.get({ port: server.address().port, path: '/../server.js' }, (r) => res(r.statusCode)));
  assert.ok([403, 404].includes(raw));

  // 单 IP 全新 search 限流（每分钟 10 次）
  let st;
  for (let i = 0; i < 11; i++) st = (await get('/api/search?q=' + encodeURIComponent('限流' + i), { headers: { 'x-forwarded-for': '9.9.9.9' } })).r.status;
  assert.strictEqual(st, 429);
  server.close();

  // 无凭证 → 503
  const a2 = createApp({ client: createClient({ secret: '', fetchImpl: fakeFetch() }), votes });
  await new Promise((r) => a2.server.listen(0, r));
  const nc = await fetch(`http://127.0.0.1:${a2.server.address().port}/api/search?q=x`);
  const ncj = await nc.json();
  assert.strictEqual(nc.status, 503);
  assert.deepStrictEqual(ncj, { error: '未配置知乎开放平台凭证', degrade: 'snapshot' });
  a2.server.close();
  console.log('server.test ok');
})().catch((e) => { console.error(e); process.exit(1); });
