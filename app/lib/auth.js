// 知乎 OAuth 令牌只在一次回调内使用。浏览器与其他云函数实例只接触本站会话。
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const NONCE = /^[A-Za-z0-9_-]{22}$/;
const SESSION_SECONDS = 7 * 86400;
const POLL_MS = 5 * 60_000;
const COOKIE = '; HttpOnly; Secure; SameSite=Lax; Path=/';
const SESSION_HEADER = 'x-kanshan-session';
const HTML = 'text/html; charset=utf-8';

function readKey(file) {
  try { return fs.readFileSync(file, 'utf8').trim(); }
  catch (err) { if (err.code === 'ENOENT') return ''; throw err; }
}

function readConfig() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'auth.json'), 'utf8')); }
  catch (err) {
    if (err.code !== 'ENOENT') throw err;
    // 旧版发布脚本按白名单打包，可能没有根目录配置；仍使用本项目登记的回调。
    return { appId: '1801', required: true, redirectUri: 'https://看山闻闻.银发的幻星灵境.com' };
  }
}

function hmac(key, value) {
  return crypto.createHmac('sha256', key).update(value).digest();
}

function validReply(reply) {
  const code = reply?.code ?? reply?.Code;
  return reply && (code == null || ['0', '20000'].includes(String(code)));
}

function getProfile(raw) {
  // 跳过完整 JSON 字符串（包括昵称里的转义引号），在 JSON.parse 前给整数 uid 加引号。
  const lossless = raw.replace(/"uid"\s*:\s*(\d+)(?=\s*[,}])|"(?:\\.|[^"\\])*"/g,
    (match, digits) => digits ? '"uid":"' + digits + '"' : match);
  const reply = JSON.parse(lossless);
  const data = reply?.data ?? reply?.Data ?? reply;
  if (!validReply(reply) || !validReply(data)) return null;
  const sub = typeof data.uid === 'string' && /^\d{1,32}$/.test(data.uid) ? data.uid : data.hash_id;
  if (typeof sub !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(sub)) return null;
  const name = typeof data.fullname === 'string' && data.fullname.trim() || '知乎用户';
  let avatar = '';
  try {
    const url = new URL(data.avatar_path);
    if (url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 1024) avatar = url.href;
  } catch { /* 头像是可选资料 */ }
  return { sub, name: name.slice(0, 100), avatar };
}

function callbackPage(message, nonce, token) {
  const title = token ? '登录成功，可以关闭此窗口' : '登录未完成';
  // 调用方仅传入固定错误文案、校验过的 nonce 及 base64url 会话；页面不引用外部资源。
  const retry = nonce ? '<a href="/auth/start?h=' + nonce + '">重试</a>' : '<button onclick="window.close()">返回作品重试</button>';
  const script = token ? `<script>
    try { if (window.opener) window.opener.postMessage({type:"kanshan:auth",token:"${token}"},location.origin); } catch {}
    setTimeout(() => window.close(), 1500);
  </script>` : '';
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title} · 看山闻闻</title><style>
    *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f6f4;color:#121212;font:16px/1.65 system-ui,sans-serif}
    main{width:min(90%,26rem);padding:2rem;background:white;border:1px solid #d6dadd;border-top:3px solid #1772f6}h1{font-size:1.4rem}p{color:#424c58}
    a,button{display:inline-block;background:#1766cf;color:white;padding:.5rem 1.25rem;border:0;border-radius:3px;text-decoration:none;font:inherit}</style>
    <main><strong>看山闻闻 · 真实度搜索</strong><h1>${title}</h1><p>${message}</p>${token ? '' : retry}</main>${script}</html>`;
}

function createAuth({ oauthKeyFile = path.join(__dirname, '..', '.zhihu-oauth-key'),
  oauthBase = 'https://openapi.zhihu.com', redirectUri,
  fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const config = readConfig();
  redirectUri ??= process.env.ZHIHU_OAUTH_REDIRECT_URI || config.redirectUri;
  const appKey = readKey(oauthKeyFile);
  const signingKey = appKey && hmac(appKey, 'kanshan-session-v1');
  const settings = { enabled: !!appKey, required: !!appKey && config.required === true, appId: config.appId };
  const pending = new Map();

  function issue(user) {
    const iat = Math.floor(now() / 1000);
    const payload = Buffer.from(JSON.stringify({ v: 1, ...user, iat, exp: iat + SESSION_SECONDS })).toString('base64url');
    return payload + '.' + hmac(signingKey, payload).toString('base64url');
  }

  function session(req) {
    const token = req.headers[SESSION_HEADER];
    if (!signingKey || typeof token !== 'string' || token.length > 4096) return null;
    const parts = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (!parts) return null;
    const expected = hmac(signingKey, parts[1]).toString('base64url');
    if (!crypto.timingSafeEqual(Buffer.from(parts[2]), Buffer.from(expected))) return null;
    try {
      const { v, sub, name, avatar, iat, exp } = JSON.parse(Buffer.from(parts[1], 'base64url'));
      const seconds = Math.floor(now() / 1000);
      if (v !== 1 || !sub || !Number.isSafeInteger(iat) || exp !== iat + SESSION_SECONDS || seconds >= exp) return null;
      return { sub, name, avatar };
    } catch { return null; }
  }

  function take(nonce) {
    const entry = pending.get(nonce);
    if (!entry) return null;
    clearTimeout(entry.timer);
    pending.delete(nonce);
    return now() < entry.expires ? entry.token : null;
  }

  function save(nonce, token) {
    take(nonce);
    const timer = setTimeout(() => pending.delete(nonce), POLL_MS).unref();
    pending.set(nonce, { token, expires: now() + POLL_MS, timer });
  }

  async function exchange(code) {
    const options = { redirect: 'error', signal: AbortSignal.timeout(12000) };
    const response = await fetchImpl(new URL('/access_token', oauthBase), { ...options, method: 'POST',
      body: new URLSearchParams({ app_id: settings.appId, app_key: appKey, grant_type: 'authorization_code', redirect_uri: redirectUri, code }) });
    if (!response.ok) return null;
    const reply = await response.json();
    const access = reply?.access_token || reply?.data?.access_token || reply?.Data?.access_token;
    if (typeof access !== 'string' || !access || !validReply(reply)) return null;
    const profile = await fetchImpl(new URL('/user', oauthBase), { ...options, headers: { Authorization: 'Bearer ' + access } });
    return profile.ok ? getProfile(await profile.text()) : null;
  }

  async function handle(req, res, url, send) {
    const route = url.pathname === '/' ? '/auth/callback' : url.pathname;
    const params = url.searchParams;
    const paths = ['/auth/start', '/auth/callback', '/auth/poll', '/auth/me', '/auth/logout'];
    if (!paths.includes(route)) return send(res, 404, { error: '登录接口不存在' });
    const method = route === '/auth/logout' ? 'POST' : 'GET';
    const allow = { Allow: method + ', OPTIONS' };
    if (req.method === 'OPTIONS') return send(res, 204, '', undefined, allow);
    if (req.method !== method) return send(res, 405, { error: '请求方法不支持' }, undefined, allow);
    if (route === '/auth/logout') return send(res, 200, { ok: true });
    if (route === '/auth/me') {
      const user = session(req);
      return user ? send(res, 200, { user }) : send(res, 401, { error: { code: 'LOGIN_REQUIRED' } });
    }
    if (!settings.enabled) return send(res, 404, { error: '当前服务未启用知乎登录' });
    if (route === '/auth/start' || route === '/auth/poll') {
      const nonce = params.get('h') || '';
      if (!NONCE.test(nonce)) return send(res, 400, { error: '登录请求已失效，请从作品重新发起登录' });
      if (route === '/auth/poll') {
        const token = take(nonce);
        return token ? send(res, 200, { token }) : send(res, 204, '');
      }
      const source = req.headers['sec-fetch-site'];
      if (source && source !== 'same-origin' && source !== 'none') return send(res, 403, callbackPage('请从作品内的知乎登录按钮发起授权。'), HTML);
      const auth = new URL('/authorize', oauthBase);
      auth.search = new URLSearchParams({ redirect_uri: redirectUri, app_id: settings.appId, response_type: 'code', state: nonce });
      return send(res, 302, '', HTML, { Location: auth.href, 'Set-Cookie': 'ks_h=' + nonce + COOKIE + '; Max-Age=600' });
    }
    const cookie = /(?:^|;\s*)ks_h=([^;]*)/.exec(req.headers.cookie || '')?.[1];
    const nonce = cookie && NONCE.test(cookie) ? cookie : '';
    res.setHeader('Set-Cookie', 'ks_h=' + COOKIE + '; Max-Age=0');
    const fail = (status, message) => send(res, status, callbackPage(message, nonce), HTML);
    if (!nonce) return fail(400, '登录关联已过期。请返回作品，重新点击“用知乎账号登录”。');
    if (params.has('state') && params.get('state') !== nonce) return fail(400, '此次授权与当前登录窗口不匹配，请重试。');
    const code = params.get('authorization_code') || params.get('code');
    if (!code) return fail(400, '没有收到知乎授权，请重试并在知乎页面确认登录。');
    try {
      const user = await exchange(code);
      if (user) {
        const token = issue(user);
        save(nonce, token);
        return send(res, 200, callbackPage('返回作品即可继续搜索。', nonce, token), HTML);
      }
    } catch { /* 不转发上游响应、授权码或网络异常（可能含敏感信息）。 */ }
    return fail(502, '未能向知乎确认登录信息，授权可能已过期，请重试。');
  }

  return { settings, session, handle };
}

module.exports = { createAuth };
