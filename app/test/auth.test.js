const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createApp } = require('../server');
const { createVotesStore } = require('../lib/votesStore');
const { version } = require('../package.json');

const uid = '969570047710216201';
const random = () => crypto.randomBytes(16).toString('base64url');
const sessionHeaders = token => ({ 'X-Kanshan-Session': token });

async function listen(t, server, port = 0) {
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  t.after(() => new Promise(done => { server.close(done); server.closeAllConnections(); }));
  return 'http://127.0.0.1:' + server.address().port;
}

async function fixture(t, { enabled = true, browser = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanshan-auth-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const oauthKeyFile = path.join(dir, '.zhihu-oauth-key');
  const key = random(), access = random(), code = random();
  if (enabled) fs.writeFileSync(oauthKeyFile, key + '\n', { mode: 0o600 });
  const state = { time: Date.now(), name: '山间观察员', wrapper: 'Data', coop: false, echoedState: true,
    exchanges: 0, profiles: 0, badRequests: 0, failure: '', callbackParam: 'authorization_code' };
  let redirectUri;
  const provider = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const json = body => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
    const bad = () => { state.badRequests++; res.writeHead(400); res.end(); };
    if (req.method === 'GET' && url.pathname === '/authorize') {
      if (url.searchParams.get('redirect_uri') !== redirectUri || url.searchParams.get('app_id') !== '1801' ||
          url.searchParams.get('response_type') !== 'code') return bad();
      const dest = new URL(redirectUri);
      dest.searchParams.set(state.callbackParam, code);
      if (state.echoedState) dest.searchParams.set('state', url.searchParams.get('state'));
      if (!browser) { res.writeHead(302, { Location: dest.href }); return res.end(); }
      // 提交真实顶层文档，让浏览器应用 COOP，单纯 302 不足以验证 opener 断开。
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (state.coop) res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      return res.end('<meta charset="utf-8"><button onclick="location.assign(\'' + dest.href + '\')">同意授权</button>');
    }
    if (req.method === 'POST' && url.pathname === '/access_token') {
      state.exchanges++;
      let raw = '';
      for await (const piece of req) raw += piece;
      const form = new URLSearchParams(raw);
      if (!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded') ||
          form.size !== 5 || form.get('app_id') !== '1801' || form.get('app_key') !== key ||
          form.get('redirect_uri') !== redirectUri || form.get('grant_type') !== 'authorization_code' ||
          form.get('code') !== code || url.search) return bad();
      if (state.failure === 'exchange') return json({ code: 401, message: [key, access, code].join(' ') });
      const data = { access_token: access };
      return json(state.wrapper ? { code: 20000, [state.wrapper]: data } : data);
    }
    if (req.method === 'GET' && url.pathname === '/user') {
      state.profiles++;
      if (req.headers.authorization !== 'Bearer ' + access || url.search || req.headers['x-oauth-token']) return bad();
      if (state.failure === 'profile') return json({ code: 404, data: 'private ' + access });
      if (state.failure === 'missing-id') return json({ fullname: state.name, headline: 'private' });
      const data = { fullname: state.name, headline: '不进会话', avatar_path: 'https://avatar.example.test/photo', hash_id: 'hash-user' };
      if (!state.hashOnly) data.uid = '__INTEGER__';
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify(state.wrapper ? { code: 20000, [state.wrapper]: data } : data).replace('"__INTEGER__"', uid));
    }
    bad();
  });
  const providerOrigin = await listen(t, provider, browser ? 4251 : 0);
  const oauthBase = providerOrigin.replace('127.0.0.1', 'localhost');
  const votesFile = path.join(dir, 'votes.json');
  const mockClient = { hasCredential: () => false, budget: () => ({}) };
  const options = { oauthKeyFile, oauthBase, votes: createVotesStore({ file: votesFile }), client: mockClient, now: () => state.time };
  // 先占用实际监听端口，再向 createApp 注入与 mock 平台登记值完全一致的回调地址。
  const host = http.createServer();
  const base = await listen(t, host, browser ? 4252 : 0);
  redirectUri = base + '/auth/callback';
  const makeApp = () => createApp({ ...options, redirectUri }).server;
  host.on('request', makeApp().listeners('request')[0]);
  const get = (route, init) => fetch(base + route, { redirect: 'manual', ...init });
  const secretsAbsent = text => {
    for (const value of [key, access, code, 'app_key', 'authorization_code']) {
      assert.ok(!text.includes(value), '响应或日志含不应公开的 OAuth 数据');
    }
  };
  const inspect = async response => {
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    secretsAbsent(JSON.stringify(Object.fromEntries(response.headers)) + await response.clone().text());
    return response;
  };
  async function start() {
    const h = random();
    const response = await inspect(await get('/auth/start?h=' + h));
    assert.equal(response.status, 302);
    const cookie = response.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/);
    for (const part of ['Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=600']) assert.ok(cookie.includes(part));
    const authorization = new URL(response.headers.get('location'));
    assert.equal(authorization.origin, oauthBase);
    assert.equal(authorization.pathname, '/authorize');
    assert.equal(authorization.searchParams.get('state'), h);
    const authorized = await fetch(authorization, { redirect: 'manual' });
    assert.equal(authorized.status, 302);
    return { h, headers: { Cookie: cookie.split(';')[0] }, dest: new URL(authorized.headers.get('location')) };
  }
  async function login(rootCallback = false) {
    const { h, headers, dest } = await start();
    const callback = await inspect(await get((rootCallback ? '/' : dest.pathname) + dest.search, { headers }));
    assert.equal(callback.status, 200);
    const html = await callback.text();
    assert.match(html, /登录成功，可以关闭此窗口/);
    const poll = await inspect(await get('/auth/poll?h=' + h));
    assert.equal(poll.status, 200);
    const { token } = await poll.json();
    assert.ok(html.includes(token));
    assert.equal((await get('/auth/poll?h=' + h)).status, 204);
    return token;
  }
  return { state, key, base, get, inspect, start, login, secretsAbsent, makeApp, votesFile };
}

test('OAuth 两种回调参数、三种 token 包装、大整数 UID 与一次性轮询', async t => {
  const f = await fixture(t);
  const logs = ['error', 'warn', 'log'].map(name => t.mock.method(console, name, () => {}));
  for (const wrapper of ['Data', 'data', '']) {
    f.state.wrapper = wrapper;
    f.state.echoedState = wrapper === 'Data';
    f.state.callbackParam = wrapper === 'data' ? 'code' : 'authorization_code';
    f.state.hashOnly = wrapper === '';
    f.state.name = '观察员 "uid":123';
    const token = await f.login(wrapper === '');
    const [payload, signature] = token.split('.');
    const data = JSON.parse(Buffer.from(payload, 'base64url'));
    assert.deepEqual(Object.keys(data).sort(), ['avatar', 'exp', 'iat', 'name', 'sub', 'v']);
    assert.equal(data.sub, f.state.hashOnly ? 'hash-user' : uid);
    assert.equal(data.name, f.state.name);
    assert.equal(data.v, 1);
    assert.equal(data.exp - data.iat, 604800);
    const key = crypto.createHmac('sha256', f.key).update('kanshan-session-v1').digest();
    assert.ok(crypto.createHmac('sha256', key).update(payload).digest('base64url') === signature);
    const me = await f.inspect(await f.get('/auth/me', { headers: sessionHeaders(token) }));
    assert.deepEqual(await me.json(), { user: { sub: data.sub, name: data.name, avatar: data.avatar } });
  }
  assert.equal(f.state.exchanges, 3);
  assert.equal(f.state.profiles, 3);
  assert.equal(f.state.badRequests, 0);
  f.secretsAbsent(JSON.stringify(logs.flatMap(log => log.mock.calls.map(call => call.arguments))));
});

test('会话跨实例校验，拒绝签名篡改、载荷篡改及到期会话', async t => {
  const f = await fixture(t);
  const other = await listen(t, f.makeApp());
  const token = await f.login();
  const get = token => fetch(other + '/auth/me', { headers: sessionHeaders(token) });
  assert.equal((await get(token)).status, 200);
  const [payload, sig] = token.split('.');
  const flip = value => (value[0] === 'A' ? 'B' : 'A') + value.slice(1);
  for (const invalid of [payload, flip(payload) + '.' + sig, payload + '.' + flip(sig), token + '=']) {
    assert.equal((await get(invalid)).status, 401);
  }
  f.state.time += 7 * 86400e3;
  assert.equal((await get(token)).status, 401);
  assert.equal((await f.get('/api/search?q=q', { headers: sessionHeaders(token) })).status, 401);
});

test('回调验证 Cookie 和可选 state；上游失败不泄漏凭据，可在原窗口重试', async t => {
  const f = await fixture(t);
  const logs = ['error', 'warn', 'log'].map(name => t.mock.method(console, name, () => {}));
  const { headers, h, dest } = await f.start();
  for (const state of ['wrong', '']) {
    dest.searchParams.set('state', state);
    assert.equal((await f.inspect(await f.get(dest.pathname + dest.search, { headers }))).status, 400);
  }
  assert.equal((await f.inspect(await f.get(dest.pathname + dest.search))).status, 400);
  assert.equal((await f.inspect(await f.get('/auth/callback', { headers }))).status, 400);
  assert.equal(f.state.exchanges, 0);
  dest.searchParams.delete('state');
  for (const failure of ['exchange', 'profile', 'missing-id']) {
    f.state.failure = failure;
    const response = await f.inspect(await f.get(dest.pathname + dest.search, { headers }));
    assert.equal(response.status, 502);
    assert.ok((await response.text()).includes('/auth/start?h=' + h));
    assert.equal((await f.get('/auth/poll?h=' + h)).status, 204);
  }
  f.secretsAbsent(JSON.stringify(logs.flatMap(log => log.mock.calls.map(call => call.arguments))));
  f.state.failure = '';
  assert.equal((await f.get(dest.pathname + dest.search, { headers })).status, 200);
  f.state.time += 5 * 60000;
  assert.equal((await f.get('/auth/poll?h=' + h)).status, 204);
  for (const route of ['/auth/start?h=!', '/auth/poll?h=!', '/auth/missing']) {
    assert.ok((await f.inspect(await f.get(route))).status >= 400);
  }
  assert.equal((await f.inspect(await f.get('/auth/logout'))).status, 405);
  assert.equal((await f.inspect(await f.get('/auth/me', { method: 'OPTIONS' }))).status, 204);
});

test('有 Key 时强制登录，公开读取正常，投票按服务端签名的 sub 记录', async t => {
  const f = await fixture(t);
  assert.deepEqual(await (await f.get('/api/config')).json(), { version, auth: { enabled: true, required: true, appId: '1801' } });
  for (const [route, method] of [['search', 'GET'], ['verify', 'GET'], ['extras', 'GET'], ['votes', 'POST']]) {
    const response = await f.get('/api/' + route, { method });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: { code: 'LOGIN_REQUIRED' } });
  }
  for (const route of ['/', '/auth.css', '/auth.js', '/api/votes', '/api/health']) assert.equal((await f.get(route)).status, 200);
  assert.equal((await (await f.get('/api/health')).json()).version, version);
  assert.equal((await f.get('/.zhihu-oauth-key')).status, 403);
  const token = await f.login(), url = 'https://example.org/vote';
  const vote = { url, cid: 'local', sub: 'untrusted', stance: 'up', reason: 'solid' };
  const response = await f.get('/api/votes', { method: 'POST', headers: sessionHeaders(token), body: JSON.stringify(vote) });
  assert.equal(response.status, 200);
  assert.ok(!(await response.text()).includes(uid));
  const stored = JSON.parse(fs.readFileSync(f.votesFile));
  assert.ok(stored[url][uid]);
  assert.ok(!JSON.stringify(stored).includes('untrusted'));
  assert.deepEqual(await (await f.inspect(await f.get('/auth/logout', { method: 'POST' }))).json(), { ok: true });
});

test('缺失 OAuth Key 时关闭登录，搜索按原有离线策略响应', async t => {
  const f = await fixture(t, { enabled: false });
  assert.deepEqual(await (await f.get('/api/config')).json(), { version, auth: { enabled: false, required: false, appId: '1801' } });
  assert.equal((await f.get('/api/search?q=test')).status, 503);
  assert.equal((await f.get('/api/extras?q=q&id=i')).status, 200);
  assert.equal((await f.get('/api/votes', { method: 'POST', body: '{}' })).status, 400);
  assert.equal((await f.inspect(await f.get('/auth/start?h=' + random()))).status, 404);
  assert.equal((await f.inspect(await f.get('/auth/me'))).status, 401);
});

// KANSHAN_AUTH_BROWSER=1 node --test --test-name-pattern=Playwright test/auth.test.js
if (process.env.KANSHAN_AUTH_BROWSER === '1') test('Playwright 跨站 iframe 的弹窗、COOP 轮询和退出', { timeout: 120000 }, async t => {
  const { chromium } = require('/tmp/pw/node_modules/playwright');
  const f = await fixture(t, { browser: true });
  const parent = await listen(t, http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><html lang="zh-CN"><title>作品嵌入测试</title><style>body{margin:0}iframe{display:block;border:0}</style>' +
      '<iframe title="看山闻闻" width="750" height="562" src="' + f.base + '/"></iframe></html>');
  }), 4253);
  const shots = '/tmp/astra/b-shots';
  fs.mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const mode of ['message', 'coop', 'blocked']) {
    f.state.coop = mode === 'coop';
    f.state.echoedState = mode !== 'coop';
    const ctx = await browser.newContext({ viewport: { width: 800, height: 600 }, reducedMotion: 'reduce' });
    try {
      const errors = [];
      ctx.on('page', page => page.on('pageerror', err => errors.push(err.name)));
      await ctx.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname === 'avatar.example.test') return route.fulfill({ path: path.join(__dirname, '../public/kanshan.png') });
        if (['localhost', '127.0.0.1'].includes(url.hostname)) return route.continue();
        return route.abort();
      });
      // 强制首种场景只能由 postMessage 交付会话。
      if (mode === 'message') await ctx.route('**/auth/poll?*', route => route.fulfill({ status: 204 }));
      if (mode === 'blocked') await ctx.addInitScript(() => {
        if (self !== top) {
          window.open = () => null;
          Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('storage blocked', 'SecurityError'); } });
        }
      });

      const page = await ctx.newPage();
      let pollDelivered = 0;
      page.on('response', r => {
        if (new URL(r.url()).pathname === '/auth/poll' && r.status() === 200) pollDelivered++;
      });
      await page.goto(parent.replace('127.0.0.1', 'localhost'));
      const frame = page.frameLocator('iframe');
      const element = page.locator('iframe');
      const gate = frame.getByRole('dialog', { name: '看山闻闻·真实度搜索' });
      const button = gate.getByRole('button', { name: '用知乎账号登录' });
      await button.waitFor();
      assert.equal(await button.evaluate(el => el === document.activeElement), true);
      await button.press('Escape');
      await button.press('Tab');
      assert.equal(await button.evaluate(el => el === document.activeElement), true);
      const bounds = await gate.evaluate(el => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.left >= 0 && r.bottom <= 562 && r.right <= 750 && el.scrollHeight <= el.clientHeight;
      });
      assert.ok(bounds, '登录门应完整位于 iframe 内');
      if (mode === 'message') await element.screenshot({ path: path.join(shots, '01-login-gate.png') });

      const opened = ctx.waitForEvent('page');
      await button.click();
      if (mode === 'blocked') {
        const fallback = gate.getByRole('link', { name: /在新标签页中登录/ });
        await fallback.waitFor();
        assert.equal(await fallback.getAttribute('target'), '_blank');
        await element.screenshot({ path: path.join(shots, '05-blocked-popup.png') });
        await fallback.click();
      }
      const popup = await opened;
      const confirm = popup.getByRole('button', { name: '同意授权' });
      await confirm.waitFor({ timeout: 8000 });
      assert.equal(await popup.evaluate(() => !!window.opener), mode === 'message');
      const closed = popup.waitForEvent('close');
      await confirm.click();
      await frame.locator('.auth-name', { hasText: f.state.name }).waitFor();
      await gate.waitFor({ state: 'hidden' });
      await closed;
      assert.equal(pollDelivered, mode === 'message' ? 0 : 1);
      if (mode !== 'blocked') {
        await page.reload();
        await frame.locator('.auth-name', { hasText: f.state.name }).waitFor();
      }
      if (mode === 'message') {
        const search = page.waitForResponse(r => new URL(r.url()).pathname === '/api/search');
        await frame.locator('.example').first().click();
        const result = await search;
        assert.ok(await result.request().headerValue('x-kanshan-session'));
        assert.equal(result.status(), 503);
        await frame.locator('.card:not(.skel)').first().waitFor();
        await element.screenshot({ path: path.join(shots, '02-search-snapshot.png') });
      }
      if (mode === 'coop') await element.screenshot({ path: path.join(shots, '03-poll-login.png') });
      if (mode === 'blocked') {
        // 已获会话仍可使用；模拟服务端过期，下一次 API 401 应清理内存并重新关门。
        f.state.time += 7 * 86400e3;
        const status = await frame.locator('body').evaluate(async () => (await fetch('/api/search?q=check')).status);
        assert.equal(status, 401);
      } else {
        await frame.locator('.auth-account summary').click();
        await frame.getByRole('button', { name: '退出登录' }).click();
      }
      await button.waitFor();
      assert.ok(await button.evaluate(() => !window.Auth.user() && !window.Auth.token()));
      if (mode === 'message') await element.screenshot({ path: path.join(shots, '04-logout.png') });
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  }
  assert.equal(f.state.badRequests, 0);
});
