const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../public/net.js'), 'utf8');
function browser(fetch, timers = {}) {
  const window = { fetch };
  vm.runInNewContext(source, { window, AbortController, DOMException, ReadableStream, Request,
    setTimeout: timers.setTimeout || setTimeout, clearTimeout });
  return window;
}
const fast = { baseDelay: 0 };
test('only a gateway rejection can replay a POST, preserving its body and auth wrapper', async () => {
  let calls = 0;
  const w = browser(async () => { throw Error('stale fetch'); });
  w.fetch = async (url, opts) => {
    assert.equal(opts.body, 'vote');
    if (++calls === 1) return new Response('{"code":"EXCEED_RATELIMIT"}', { status: 429 });
    return new Response('application quota', { status: 429 });
  };
  const r = await w.Net.fetch('/votes', { method: 'POST', body: 'vote' }, fast);
  assert.equal(calls, 2);
  assert.equal(r.status, 429);
  assert.equal(await r.text(), 'application quota');
});
test('unsafe methods keep original responses and do not retry ambiguous failures', async () => {
  for (const status of [400, 406, 429, 502, 503, 504, 0]) {
    let calls = 0;
    const response = status && new Response('app error', { status });
    const w = browser(async () => { calls++; if (!status) throw TypeError('disconnected'); return response; });
    const pending = w.Net.fetch('/votes', { method: 'POST' }, fast);
    if (status) assert.equal(await pending, response);
    else await assert.rejects(pending, /disconnected/);
    assert.equal(calls, 1);
  }
});
test('safe methods retry network and gateway failures with bounded attempts', async () => {
  for (const method of ['HEAD', 'GET']) {
    let i = 0;
    const w = browser(async () => {
      const status = [0, 502, 503, 504, 200][i++];
      if (!status) throw TypeError('offline');
      return new Response(null, { status });
    });
    assert.equal((await w.Net.fetch('/x', { method }, fast)).status, 200);
    assert.equal(i, 5);
  }
  let tries = 0;
  const w = browser(async () => { tries++; return new Response('EXCEED_RATELIMIT', { status: 429 }); });
  assert.equal((await w.Net.fetch('/x', {}, fast)).status, 429);
  assert.equal(tries, 7);
});
test('Retry-After seconds and HTTP dates take precedence over the backoff cap', async () => {
  for (const header of ['9', new Date(Date.now() + 12000).toUTCString()]) {
    const delays = [];
    let i = 0;
    const w = browser(async () => ++i === 1 ? new Response(null, { status: 503, headers: { 'Retry-After': header } }) : new Response('ok'), {
      setTimeout(fn, ms) { if (ms === 30000) return setTimeout(fn, ms); delays.push(ms); return setTimeout(fn, 0); },
    });
    assert.equal(await (await w.Net.fetch('/read')).text(), 'ok');
    assert.equal(delays.length, 1);
    assert(delays[0] >= 9000);
  }
});
test('per-attempt timeout retries reads and caller cancellation stops the retry loop', async () => {
  let tries = 0;
  const w = browser((_url, { signal }) => new Promise((_, reject) => {
    tries++;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  await assert.rejects(w.Net.fetch('/read', {}, { ...fast, retries: 1, timeout: 10 }), { name: 'TimeoutError' });
  assert.equal(tries, 2);
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 10);
  await assert.rejects(w.Net.fetch('/read', { signal: ctrl.signal }), { name: 'AbortError' });
  assert.equal(tries, 3);
});
test('four slots include the transfer after headers and every returned body remains readable', async () => {
  let active = 0, peak = 0;
  const w = browser(async () => new Response(new ReadableStream({
    start(controller) {
      peak = Math.max(++active, peak);
      setTimeout(() => { controller.enqueue(Uint8Array.of(42)); active--; controller.close(); }, 15);
    },
  })));
  const bodies = await Promise.all(Array.from({ length: 12 }, async () => new Uint8Array(await (await w.Net.fetch('/asset')).arrayBuffer())));
  assert.equal(peak, 4);
  assert(bodies.every(b => b[0] === 42));
});
