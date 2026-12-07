// 所有 HTTP 只访问回环地址；外部搜索、论文和快照均由本地桩提供。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { createApp, CONST } = require('../server');
const { createClient, BudgetError } = require('../lib/zhihuClient');
const { createVotesStore, LIMIT } = require('../lib/votesStore');
const { createLimiter } = require('../lib/rateLimit');
const extras = require('../lib/extras');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const item = (id) => ({ id, url: 'https://example.org/' + id, engine: 'zhihu', title: id, author: '小甲', text: '去年我在深圳开户，排队花了45分钟。' });
const clientFor = (search) => ({ hasCredential: () => true, budget: () => ({}), search });
function storeFor(t) {
  const dir = fs.mkdtempSync(path.join(__dirname, 'votes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'votes.json');
}
async function start(t, options) {
  const votes = createVotesStore({ file: storeFor(t) });
  const { server } = createApp({ votes, trustProxy: false, extras: { getExtras: async () => ({ papers: [], firstSeen: null }) }, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((done) => { server.close(done); server.closeAllConnections(); }));
  const base = 'http://127.0.0.1:' + server.address().port;
  return (p, opts) => fetch(base + p, opts);
}

test('相同 q 共享召回、印证和 extras，过期后旧 id 及证据同时失效', async (t) => {
  let clock = 1, id = 'first', calls = 0, extraCalls = 0;
  const client = clientFor(async () => {
    calls++;
    await delay(5);
    const result = item(id);
    return { items: [result, { ...result, url: result.url + '/alias' }], cached: false };
  });
  const get = await start(t, { now: () => clock, client, extras: {
    async getExtras() { extraCalls++; await delay(5); return { papers: [], firstSeen: null }; },
  } });
  const results = await Promise.all(Array.from({ length: 12 }, () => get('/api/search?q=Q').then((r) => r.json())));
  assert(results.every((r) => r.items.length === 1));
  assert.equal(results.filter((r) => !r.cached).length, 1);
  assert.equal(calls, 2);
  const vs = await Promise.all([1, 2].map(() => get('/api/verify?q=Q&id=first').then((r) => r.json())));
  assert(vs.every((v) => v.evidence.answerId === 'first'));
  assert.equal(calls, 4);
  assert.deepEqual(vs.map((v) => v.evidence.calls).sort(), [0, 2]);
  const v = await (await get('/api/verify?q=Q&id=first')).json();
  assert(v.evidence.cached);
  assert.equal(v.evidence.calls, 0);
  assert(v.evidence.excluded.some((e) => e.reason === 'self'));
  await Promise.all([1, 2].map(() => get('/api/extras?q=Q&id=first')));
  assert.equal(extraCalls, 1);
  clock += CONST.POOL_TTL;
  id = 'new';
  assert.deepEqual(await (await get('/api/extras?q=Q&id=first')).json(), { papers: [], firstSeen: null });
  assert.equal(extraCalls, 1);
  assert.equal((await get('/api/verify?q=Q&id=first')).status, 404);
  assert.equal(calls, 6);
  assert.equal((await (await get('/api/search?q=Q')).json()).items[0].id, 'new');
});

test('参数、方法与静态响应头；超长及空查询不消耗上游调用', async (t) => {
  let calls = 0;
  const get = await start(t, { client: clientFor(async () => { calls++; return { items: [] }; }) });
  for (const route of ['search', 'verify', 'extras']) {
    for (const q of ['  ', '字'.repeat(61)]) assert.equal((await get('/api/' + route + '?id=a&q=' + encodeURIComponent(q))).status, 400);
  }
  for (const route of ['extras', 'verify']) assert.equal((await get('/api/' + route + '?q=a')).status, 400);
  assert.deepEqual(await (await get('/api/extras?q=a&id=absent')).json(), { papers: [], firstSeen: null });
  const options = await get('/api/votes', { method: 'OPTIONS' });
  assert.equal(options.status, 204);
  assert.match(options.headers.get('allow'), /POST/);
  assert.equal((await get('/api/search?q=a', { method: 'POST' })).status, 405);
  assert.equal((await get('/api/votes', { method: 'PATCH' })).status, 405);
  assert.equal((await get('/api/unknown', { method: 'OPTIONS' })).status, 404);
  const h = await get('/api/health', { method: 'HEAD' });
  assert.equal(await h.text(), '');
  assert.equal(h.headers.get('cache-control'), 'no-store');
  for (const [name, type, cache] of [
    ['/', 'text/html', 'no-cache'], ['/shared/score.js', 'text/javascript', 'no-cache'],
    ['/vendor/ort-wasm-simd-threaded.jsep.wasm', 'application/wasm', 'immutable'],
    ['/vendor/ort-wasm-simd-threaded.jsep.mjs', 'text/javascript', 'immutable'],
    ['/models/Xenova/bge-small-zh-v1.5/onnx/model_quantized.onnx', 'application/octet-stream', 'immutable'],
  ]) {
    const r = await get(name, { method: 'HEAD' });
    assert.equal(r.status, 200);
    assert(r.headers.get('content-type').startsWith(type));
    assert(r.headers.get('cache-control').includes(cache));
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert(Number(r.headers.get('content-length')) > 0);
    assert.equal(await r.text(), '');
  }
  assert.equal((await get('/missing.css')).status, 404);
  assert.equal((await get('/%')).status, 400);
  assert.equal((await get('/.hidden')).status, 403);
  assert.equal(calls, 0);
  assert.equal((await get('/api/search?q=' + encodeURIComponent('🙂'.repeat(60)))).status, 200);
});

test('单路召回及定向检索失败可恢复；双路失败安全返回且可重新搜索', async (t) => {
  const marker = 'private-upstream-fixture';
  const logs = t.mock.method(console, 'error', () => {});
  let mode = 'partial', clock = 1, calls = 0;
  const get = await start(t, { now: () => clock, client: clientFor(async (_engine, query) => {
    calls++;
    if (mode === 'all' || (mode === 'partial' && query.endsWith(CONST.SUFFIX)) || mode === 'verify-fail')
      throw new Error(marker);
    return { items: [item('x')] };
  }) });
  const s = await (await get('/api/search?q=partial')).json();
  assert.equal(s.items.length, 1);
  assert.equal(calls, 2);
  mode = 'verify-fail';
  const degraded = await (await get('/api/verify?q=partial&id=x')).json();
  assert.equal(degraded.evidence.cached, false);
  mode = 'ok';
  assert.equal((await (await get('/api/verify?q=partial&id=x')).json()).evidence.calls, 2);
  clock += CONST.PARTIAL_TTL;
  assert.equal((await (await get('/api/search?q=partial')).json()).cached, false);
  mode = 'all';
  const r = await get('/api/search?q=errors');
  assert.equal(r.status, 502);
  const body = await r.text();
  assert(!body.includes(marker) && !body.includes(' at '));
  assert(!JSON.stringify(logs.mock.calls.map((c) => c.arguments)).includes(marker));
  mode = 'ok';
  assert.equal((await get('/api/search?q=errors')).status, 200);
});

test('新召回池的限流对 search 和 verify 一致；窗口期后恢复', async (t) => {
  let clock = 0, calls = 0;
  const get = await start(t, { now: () => clock, client: clientFor(async () => { calls++; return { items: [] }; }) });
  for (let i = 0; i < CONST.SEARCH_PER_IP; i++) assert.equal((await get('/api/search?q=q' + i)).status, 200);
  assert.equal((await get('/api/verify?q=fresh&id=x', { headers: { 'X-Forwarded-For': '192.0.2.4' } })).status, 429);
  assert.equal((await get('/api/search?q=q0')).status, 200);
  assert.equal(calls, 2 * CONST.SEARCH_PER_IP);
  clock += 60000;
  assert.equal((await get('/api/verify?q=fresh&id=x')).status, 404);
  const limit = createLimiter(1, () => clock);
  assert.equal(limit('a'), false); assert.equal(limit('a'), true); assert.equal(limit('b'), false);
  clock += 60000;
  assert.equal(limit('a'), false);
});

test('投票字段和批量查询的上限、前端与旧契约、请求体按字节读取', async (t) => {
  const get = await start(t, { client: clientFor(async () => ({ items: [] })) });
  const url = 'https://example.org/a';
  const vote = { url, cid: 'local', stance: 'up', reason: 'solid' };
  const post = (body) => get('/api/votes', { method: 'POST', body: JSON.stringify(body) });
  for (const changes of [
    { url: 'relative/path' }, { url: url + 'x'.repeat(LIMIT.maxUrl) }, { cid: ' ' }, { cid: 'a'.repeat(65) },
    { stance: 'neutral' }, { reason: undefined }, { reason: '' }, { reason: 'invalid' }, { reason: 'fake' }, { comment: {} },
    { comment: '字'.repeat(201) }, { quotes: 'bad' }, { quotes: [null] }, { quotes: ['a'.repeat(201)] }, { quotes: Array(6).fill('q') },
  ]) assert.equal((await post({ ...vote, ...changes })).status, 400);
  assert.equal((await post([])).status, 400);
  assert.equal((await post(null)).status, 400);
  assert.equal((await get('/api/votes', { method: 'POST', body: '字'.repeat(7000) })).status, 413);
  const api = (await get('/api/health')).url.replace('/api/health', '/api/votes');
  // 在多字节字符中间分块，覆盖无 Content-Length 的实际 Node 请求。
  const chunked = (buf) => new Promise((resolve, reject) => {
    const r = http.request(api, { method: 'POST' }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(parts)) }));
    });
    r.on('error', reject);
    const split = Math.max(1, buf.indexOf(Buffer.from('证')) + 1);
    r.write(buf.subarray(0, split));
    r.end(buf.subarray(split));
  });
  assert.equal((await chunked(Buffer.alloc(CONST.BODY_MAX + 1, 32))).status, 413);
  const v = await chunked(Buffer.from(JSON.stringify({ ...vote, stance: 'agree', reason: '证据扎实' })));
  assert.equal(v.status, 200);
  assert.equal(v.json.agg.reasons['证据扎实'], 1);
  assert.equal(v.json.agg.agree, 1);
  const updated = await (await post({ ...vote, stance: 'down', reason: 'fake' })).json();
  assert.equal(updated.agg.n, 1);
  assert.equal(updated.agg.fake, 1);
  const browser = await (await post({ ...vote, cid: 'second' })).json();
  assert.equal(browser.agg.solid, 1);
  assert.equal(browser.agg.agree, 0);
  const both = await (await get('/api/votes?urls=' + encodeURIComponent(url))).json();
  assert.equal(both.aggs[url].agree, 1);
  assert.equal(both.agg[url].fake, 1);
  assert.equal(both.agg[url].solid, 1);
  assert.equal((await get('/api/votes?urls=invalid')).status, 400);
  assert.equal((await get('/api/votes?urls=' + Array(51).fill(url).join(','))).status, 400);
});

test('持久化向后兼容；损坏文件和只读文件系统降级且保留最近投票', (t) => {
  const file = storeFor(t), url = 'https://z.example/1';
  fs.writeFileSync(file, JSON.stringify({ [url]: { legacy: { stance: 'agree', reason: '认同观点' }, invalid: null } }));
  const store = createVotesStore({ file });
  assert.equal(store.agg(url).n, 1);
  assert(store.add({ url, stance: 'up', reason: 'solid', cid: 'constructor' }).ok);
  assert.equal(createVotesStore({ file }).agg(url).reasons['证据扎实'], 1);
  const writes = t.mock.method(fs, 'writeFileSync', () => { throw Object.assign(new Error('read-only'), { code: 'EROFS' }); });
  assert(store.add({ url, stance: 'disagree', reason: '证据不实', cid: 'legacy' }).ok);
  assert.equal(store.persisted(), false);
  assert.equal(store.agg(url).disagree, 1);
  assert.equal(createVotesStore({ file }).agg(url).disagree, 0);
  writes.mock.restore();
  fs.writeFileSync(file, 'not JSON');
  assert.equal(createVotesStore({ file }).agg(url).n, 0);
});

const response = (data) => ({ ok: true, status: 200, json: async () => data });
const empty = response({ Code: 0, Data: { Items: [] } });
test('队列在实际调用及退避重试前检查当天预算，相同查询只发送一次', async () => {
  let calls = 0;
  const opts = { secret: 'offline-fixture', sleep: async () => {}, limits: { zhihu: 1 } };
  const c = createClient({ ...opts, fetchImpl: async () => { calls++; return empty; } });
  const results = await Promise.allSettled(['a', 'a', 'b'].map((q) => c.search('zhihu', q)));
  assert.equal(results[0].value.cached, false);
  assert.equal(results[1].value.cached, true);
  assert(results[2].reason instanceof BudgetError);
  assert.equal(c.budget().zhihu.used, 1);
  assert.equal(calls, 1);
  const retry = createClient({ ...opts, fetchImpl: async () => response({ Code: 30001 }) });
  await assert.rejects(retry.search('zhihu', 'a'), BudgetError);
  assert.equal(retry.budget().zhihu.used, 1);
});

test('上游非法 JSON、错误结构、超时不会污染缓存或阻塞后续任务', async (t) => {
  const replies = [
    { ok: true, status: 200, json: async () => { throw new SyntaxError('bad JSON'); } },
    response(null), response({}), response({ Data: { Items: {} } }),
    response({ Code: 5000, Message: 'upstream-private-fixture' }),
  ];
  let hanging = false;
  const c = createClient({ secret: 'offline-fixture', sleep: async () => {}, timeoutMs: 25,
    fetchImpl: async (_url, { signal }) => {
      if (hanging) return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      return replies.shift() || response({ Data: { Items: [null, { Url: 'relative' }, { Url: 'https://z.example/1' }] } });
    },
  });
  for (let i = 0; i < 5; i++) await assert.rejects(c.search('zhihu', 'q'), (e) => !e.message.includes('upstream-private-fixture'));
  hanging = true;
  // 通过实际 HTTP 响应验证超时与清队列，监听句柄也保持测试事件循环活跃。
  const get = await start(t, { client: c });
  assert.equal((await get('/api/search?q=timeout')).status, 502);
  hanging = false;
  const r = await c.search('zhihu', 'q');
  assert.equal(r.cached, false);
  assert.deepEqual(r.items.map((x) => x.url), ['https://z.example/1']);
  assert.equal((await get('/api/health')).status, 200);
});

test('可选文献和快照独立降级，包括坏 JSON、超时以及非网页链接', async () => {
  const base = { query: '深圳银行', url: 'https://example.org' };
  const r = await extras.getExtras({ ...base, fetchImpl: async (url) => {
    if (url.includes('openalex')) return response({ results: [null, { title: '深圳银行史' }] });
    return response({ archived_snapshots: { closest: { available: true, url: 'about:blank' } } });
  } });
  assert.deepEqual(r, { papers: [{ title: '深圳银行史', year: null, doi: '' }], firstSeen: null });
  const bad = await extras.getExtras({ ...base, fetchImpl: async () => ({ ok: true, json: async () => { throw new SyntaxError(); } }) });
  assert.deepEqual(bad, { papers: [], firstSeen: null });
  assert.deepEqual(await extras.papers('q', async () => response({ results: {} })), []);
  const clock = setTimeout(() => {}, extras.TIMEOUT + 5000);
  try {
    const timed = await extras.getExtras({ ...base, fetchImpl: async (url, { signal }) => {
      if (url.includes('archive.org')) return response({ archived_snapshots: { closest: { available: true, url: 'https://web.archive.org/example', timestamp: '20200101' } } });
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    } });
    assert.deepEqual(timed, { papers: [], firstSeen: { url: 'https://web.archive.org/example', ts: '20200101' } });
  } finally { clearTimeout(clock); }
});

test('实际服务入口遵循 PORT，异常请求后可继续提供健康检查', { timeout: 10000 }, async (t) => {
  const app = spawn(process.execPath, [path.join(__dirname, '../server.js')], {
    env: { PORT: '0', ZHIHU_ACCESS_SECRET: 'offline-fixture' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stopped = once(app, 'exit');
  t.after(async () => { app.kill(); await stopped; });
  const [line] = await once(app.stdout, 'data');
  const port = Number(String(line).match(/localhost:(\d+)/)?.[1]);
  assert(port > 0 && port !== 3000);
  const base = 'http://127.0.0.1:' + port;
  assert.equal((await fetch(base + '/%')).status, 400);
  const r = await fetch(base + '/api/health');
  assert.equal((await r.json()).ok, true);
});

test('静态文件越出根目录时拒绝，文件读取中断后服务仍可用', async (t) => {
  const { Readable } = require('node:stream');
  const get = await start(t, { client: clientFor(async () => ({ items: [] })) });
  const rp = t.mock.method(fs.promises, 'realpath', async () => __filename);
  assert.equal((await get('/example.txt', { method: 'HEAD' })).status, 403);
  rp.mock.restore();
  const open = t.mock.method(fs.promises, 'open', async () => ({
    stat: async () => ({ size: 100, isFile: () => true }),
    createReadStream: () => new Readable({ read() { this.destroy(new Error('fixture read error')); } }),
  }));
  await assert.rejects(async () => (await get('/signals.js')).arrayBuffer());
  open.mock.restore();
  assert.equal((await get('/api/health')).status, 200);
});

test('预热失败时保留已有快照及索引，日志不包含上游错误原文', async (t) => {
  const { prewarm } = require('../scripts/prewarm');
  const out = path.dirname(storeFor(t));
  const examples = [{ slug: 'sample', label: '测试', query: '样例' }];
  const expected = path.join(out, 'sample.json');
  const index = path.join(out, 'index.json');
  const marker = 'private-error-fixture';
  const error = t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  await prewarm({ out, examples, fetchImpl: async () => response({ items: [] }) });
  const before = fs.readFileSync(expected, 'utf8');
  for (const fetchImpl of [
    async () => { throw new Error(marker); },
    async () => ({ ok: true, json: async () => { throw new SyntaxError(marker); } }),
    async () => response({}),
    async () => ({ ok: false, status: 502, json: async () => ({ error: marker }) }),
  ]) {
    await prewarm({ out, examples, fetchImpl });
    assert.deepEqual(JSON.parse(fs.readFileSync(index, 'utf8')), examples);
    assert.equal(fs.readFileSync(expected, 'utf8'), before);
  }
  assert.equal(error.mock.callCount(), 4);
  assert(!JSON.stringify(error.mock.calls.map((c) => c.arguments)).includes(marker));
});

test('PORT 配置无效时输出简短诊断', async () => {
  const app = spawn(process.execPath, [path.join(__dirname, '../server.js')], {
    env: { PORT: 'invalid' }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  let output = '';
  app.stderr.on('data', (c) => { output += c; });
  const [code] = await once(app, 'exit');
  assert.equal(code, 1);
  assert.match(output.trim(), /^PORT 必须是 0–65535 的整数$/);
});

test('可选适配器抛错后释放缓存，下次请求可重试', async (t) => {
  let calls = 0;
  const get = await start(t, { client: clientFor(async () => ({ items: [item('id')] })), extras: {
    getExtras() {
      if (++calls === 1) throw new Error('fixture');
      return Promise.resolve({ papers: [{ title: '示例' }], firstSeen: null });
    },
  } });
  await get('/api/search?q=q');
  assert.deepEqual(await (await get('/api/extras?q=q&id=id')).json(), { papers: [], firstSeen: null });
  assert.deepEqual((await (await get('/api/extras?q=q&id=id')).json()).papers, [{ title: '示例' }]);
});

test('extras 只对事实断言查论文，空结果短时复用后可恢复', async (t) => {
  let clock = 0;
  const queries = [];
  const fact = { ...item('fact'), text: '2024年，汇丰发布年报，共收到435份合同。' };
  const get = await start(t, { now: () => clock, client: clientFor(async () => ({ items: [item('experience'), fact] })), extras: {
    async getExtras({ query }) { queries.push(query); return { papers: [], firstSeen: null }; },
  } });
  await get('/api/search?q=q');
  await get('/api/extras?q=q&id=experience');
  await get('/api/extras?q=q&id=fact');
  await get('/api/extras?q=q&id=fact');
  assert.equal(queries.length, 2);
  assert.equal(queries[0], '');
  assert.match(queries[1], /汇丰/);
  clock += CONST.PARTIAL_TTL;
  await get('/api/extras?q=q&id=fact');
  assert.equal(queries.length, 3);
});

test('可信反向代理使用最后一跳地址；直接连接按套接字限流', async (t) => {
  const get = await start(t, { trustProxy: true, client: clientFor(async () => ({ items: [] })) });
  const request = (i, lastHop) => get('/api/search?q=q' + i, { headers: { 'X-Forwarded-For': '192.0.2.1, ' + lastHop } });
  for (let i = 0; i < CONST.SEARCH_PER_IP; i++) assert.equal((await request(i, '192.0.2.2')).status, 200);
  assert.equal((await request(11, '192.0.2.2')).status, 429);
  assert.equal((await request(11, '192.0.2.3')).status, 200);
});
