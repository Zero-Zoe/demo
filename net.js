// All same-page requests share these four slots, including reading the body.
(function (root) {
  'use strict';
  const queue = [];
  let active = 0;

  function acquire(signal) {
    signal?.throwIfAborted();
    if (active < 4) { active++; return Promise.resolve(); }
    return new Promise((resolve, reject) => {
      function start() { signal?.removeEventListener('abort', abort); resolve(); }
      function abort() { queue.splice(queue.indexOf(start), 1); reject(signal.reason); }
      queue.push(start);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
  function release() {
    if (queue.length) queue.shift()();
    else active--;
  }
  function pause(ms, signal) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
      function abort() { clearTimeout(timer); reject(signal.reason); }
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
  function retryAfter(response) {
    const value = response?.headers.get('Retry-After');
    if (!value) return 0;
    const seconds = Number(value);
    return Math.max(0, Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now() || 0);
  }

  async function fetchWithRetry(url, opts = {}, policy = {}) {
    const { retries = 6, timeout = 30000, baseDelay = 400, onRetry, onBytes } = policy;
    const method = (opts.method || url.method || 'GET').toUpperCase();
    const safe = method === 'GET' || method === 'HEAD';
    const signal = opts.signal || url.signal;
    // Preserve a replayable body if the caller supplied a stream.
    if (typeof ReadableStream !== 'undefined' && opts.body instanceof ReadableStream) {
      url = new Request(url, opts);
      opts = {};
    }
    for (let n = 0; ; n++) {
      await acquire(signal);
      const ctrl = new AbortController();
      const abort = () => ctrl.abort(signal.reason);
      const timer = setTimeout(() => ctrl.abort(new DOMException('请求超时', 'TimeoutError')), timeout);
      let response;
      try {
        signal?.throwIfAborted();
        signal?.addEventListener('abort', abort, { once: true });
        const input = typeof Request !== 'undefined' && url instanceof Request ? url.clone() : url;
        response = await root.fetch(input, { ...opts, signal: ctrl.signal });
        let retry = safe && [502, 503, 504].includes(response.status);
        if (response.status === 429 && n < retries) retry = (await response.clone().text()).includes('EXCEED_RATELIMIT');
        if (!retry || n >= retries) {
          if (response.ok && response.body) {
            // Keep the native Response (url, headers, body) intact for the caller.
            const reader = response.clone().body.getReader();
            const total = Number(response.headers.get('Content-Length')) || 0;
            let loaded = 0;
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              loaded += value.byteLength;
              onBytes?.(loaded, total);
            }
          }
          return response;
        }
        if (onRetry) await onRetry(response.clone());
        void response.body?.cancel().catch(() => {});
      } catch (err) {
        if (signal?.aborted) throw signal.reason;
        if (!safe || n >= retries) throw ctrl.signal.aborted ? ctrl.signal.reason : err;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        release();
      }
      const delay = Math.min(6000, baseDelay * 2 ** n * (0.8 + Math.random() * 0.4));
      await pause(Math.max(delay, retryAfter(response)), signal);
    }
  }
  root.Net = { fetch: fetchWithRetry };
})(typeof window !== 'undefined' ? window : globalThis);
