// 回调地址被知乎固定为作品链接原文；授权与换 token 必须原样使用，不能被 URL 规范化成 punycode 或补尾斜杠。
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');

const REGISTERED = 'https://看山闻闻.银发的幻星灵境.com';

test('默认 redirect_uri 与知乎登记值逐字一致', async (t) => {
  delete process.env.ZHIHU_OAUTH_REDIRECT_URI;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-redirect-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const oauthKeyFile = path.join(dir, 'key');
  fs.writeFileSync(oauthKeyFile, 'dummy-key-for-test\n');
  const { server } = createApp({ oauthKeyFile, client: { hasCredential: () => false, budget: () => ({}) } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const h = crypto.randomBytes(16).toString('base64url');
  const res = await fetch(`http://127.0.0.1:${server.address().port}/auth/start?h=${h}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  const loc = res.headers.get('location');
  assert.equal(new URL(loc).searchParams.get('redirect_uri'), REGISTERED);
  assert.ok(loc.includes('redirect_uri=' + encodeURIComponent(REGISTERED).replace(/%20/g, '+')), loc);
  assert.ok(!loc.includes('xn--'), '不应被转成 punycode');
});
