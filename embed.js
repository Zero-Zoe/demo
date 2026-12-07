// bge-small-zh and ORT run in the page. Only same-origin static assets are fetched.
(function (root) {
  'use strict';
  const MODEL = 'Xenova/bge-small-zh-v1.5';
  const MODEL_DIR = 'models/' + MODEL + '/';
  const ORT = 'vendor/ort-wasm-simd-threaded.jsep';
  const CACHE = 'kanshan-model-v1';
  const base = new URL('./', document.baseURI);
  const url = path => new URL(path, base).href;
  const memory = new Map();
  const vectors = new Map();
  const inferences = new Set();
  const importFailures = new Map();
  let state = new URLSearchParams(location.search).get('embed') === '0' ? 'off' : 'idle';
  let progress = { loaded: 0, total: 0 };
  let lastError = null, ortFailure = null;
  let extractor = null, current = null, cleaning = null;

  function problem(code, message, detail = '') {
    return Object.assign(new Error(message), { code, detail: String(detail) });
  }
  function publish() { root.dispatchEvent(new Event('embedchange')); }
  function describe(e) { return { code: e.code, message: e.message, detail: e.detail || '' }; }
  function check(run) { run.controller.signal.throwIfAborted(); }
  function heartbeat(run) {
    check(run);
    clearTimeout(run.timer);
    run.timer = setTimeout(() => {
      const e = problem('STALLED', '连续 30 秒没有加载进展，请检查网络后重新加载。');
      run.controller.abort(e);
      state = 'error'; lastError = describe(e); publish();
    }, 30000);
  }
  function count(run, path, loaded, total) {
    heartbeat(run);
    const old = run.sizes.get(path) || { loaded: 0, total: 0 };
    const next = { loaded: Math.max(old.loaded, loaded), total: Math.max(old.total, loaded, total) };
    progress = { loaded: progress.loaded + next.loaded - old.loaded, total: progress.total + next.total - old.total };
    run.sizes.set(path, next);
    publish();
  }
  function storageIssue(run, e) {
    run.disk = null;
    run.warning = describe(problem('NO_STORAGE', '浏览器限制了本地缓存，本次模型保存在内存中。', e.message));
    if (!run.controller.signal.aborted) { lastError = run.warning; publish(); }
  }

  // Pace this background queue at just under four starts/second. API traffic
  // keeps its own Net slots, even while a part is backing off or downloading.
  function request(run, path, onBytes, cacheMode = 'no-store') {
    const job = run.queue.then(async () => {
      check(run);
      const wait = run.nextStart - performance.now();
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
      check(run);
      run.nextStart = performance.now() + 270;
      const r = await root.Net.fetch(url(path), { signal: run.controller.signal, cache: cacheMode }, {
        onBytes: (n, total) => { heartbeat(run); onBytes?.(n, total); },
      });
      if (r.status === 406) throw problem('HTTP_406', '网关拒绝了这个文件，请重新加载。', path);
      if (r.status === 429) throw problem('HTTP_429', '网关请求过于频繁，请稍后重新加载。', path);
      return r;
    });
    run.queue = job.then(() => {}, () => {});
    return job;
  }
  async function readManifest(run) {
    const r = await request(run, 'chunks.json');
    if (r.status === 404) return {};
    if (!r.ok) throw problem('TIMEOUT', '分片清单暂时无法下载。', 'HTTP ' + r.status);
    let manifest;
    try { manifest = await r.json(); } catch { /* invalid manifest */ }
    if (manifest?.v !== 1 || !manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files))
      throw problem('INTEGRITY', '分片清单损坏，请刷新后重试。');
    for (const [path, f] of Object.entries(manifest.files)) {
      if (!Number.isSafeInteger(f?.size) || f.size <= 0 || !Number.isSafeInteger(f.parts) ||
          f.parts !== Math.ceil(f.size / 921600) || !/^[0-9a-f]{64}$/.test(f.sha256))
        throw problem('INTEGRITY', '分片清单中的文件信息有误。', path);
      if (path === ORT + '.wasm' || path.startsWith(MODEL_DIR)) count(run, path, 0, f.size);
    }
    return manifest.files;
  }
  function response(blob, hash) {
    const headers = { 'Content-Length': String(blob.size), 'Content-Type': blob.type || 'application/octet-stream' };
    if (hash) headers['X-Kanshan-SHA256'] = hash;
    return new Response(blob, { headers });
  }
  async function readFile(run, path) {
    check(run);
    const entry = run.manifest[path];
    const key = url(path);
    let hit = memory.get(key);
    if (run.disk) {
      try { hit = await run.disk.match(key) || hit; } catch (e) { storageIssue(run, e); }
    }
    if (hit && (!entry || (+hit.headers.get('Content-Length') === entry.size && hit.headers.get('X-Kanshan-SHA256') === entry.sha256))) {
      const blob = await hit.clone().blob();
      count(run, path, blob.size, blob.size);
      return blob;
    }

    let blob;
    if (entry) {
      const bytes = new Uint8Array(entry.size);
      let offset = 0;
      for (let i = 0; i < entry.parts; i++) {
        const part = path + '.' + String(i).padStart(3, '0') + '?v=' + entry.sha256;
        const r = await request(run, part);
        if (!r.ok) throw problem('INTEGRITY', '模型分片缺失，请稍后重新加载。', part + ' HTTP ' + r.status);
        const data = new Uint8Array(await r.arrayBuffer());
        if (data.length !== Math.min(921600, entry.size - offset)) throw problem('INTEGRITY', '模型分片长度校验失败。', part);
        bytes.set(data, offset);
        offset += data.length;
        count(run, path, offset, entry.size);
      }
      if (!root.crypto?.subtle) throw problem('INTEGRITY', '浏览器无法校验模型文件，请使用 HTTPS 打开。');
      const digest = new Uint8Array(await root.crypto.subtle.digest('SHA-256', bytes));
      const hex = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
      if (offset !== entry.size || hex !== entry.sha256) throw problem('INTEGRITY', '模型文件校验失败，请重新加载。', path);
      blob = new Blob([bytes]);
    } else {
      const r = await request(run, path, (n, size) => count(run, path, n, size));
      if (r.status === 404) return null;
      if (!r.ok) throw problem('TIMEOUT', '模型文件暂时无法下载。', path + ' HTTP ' + r.status);
      blob = await r.blob();
    }
    count(run, path, blob.size, blob.size);
    const result = response(blob, entry?.sha256);
    if (run.disk) {
      try { await run.disk.put(key, result.clone()); } catch (e) { storageIssue(run, e); }
    }
    check(run);
    if (!run.disk) memory.set(key, result);
    root.dispatchEvent(new Event('embedcachechange'));
    return blob;
  }
  function file(run, path) {
    // Transformers may ask for config.json more than once in the same load.
    if (!run.files.has(path)) run.files.set(path, readFile(run, path));
    return run.files.get(path);
  }
  async function moduleAt(run, path) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const n = importFailures.get(path) || 0;
      const ref = path + (n ? '?r=' + n : '');
      const r = await request(run, ref, null, 'force-cache');
      if (!r.ok) throw problem('IMPORT_FAILED', '浏览器无法取得模型运行组件。', ref + ' HTTP ' + r.status);
      try { return { module: await import(url(ref)), href: url(ref) }; }
      catch (e) {
        importFailures.set(path, n + 1);
        if (attempt === 3) throw problem('IMPORT_FAILED', '浏览器无法载入模型运行组件。', e.message);
        await new Promise(resolve => setTimeout(resolve, 400 * 2 ** attempt + Math.random() * 150));
      }
    }
  }
  async function init(run) {
    heartbeat(run);
    if (typeof WebAssembly === 'undefined') throw problem('NO_WASM', '此浏览器不支持 WebAssembly，当前使用字面搜索。');
    try { run.disk = await root.caches.open(CACHE); } catch (e) { storageIssue(run, e); }
    run.manifest = await readManifest(run);
    const { module: { env, pipeline } } = await moduleAt(run, 'vendor/transformers.min.js');
    const glue = await moduleAt(run, ORT + '.mjs');
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.localModelPath = url('models/');
    env.useBrowserCache = false;
    env.useCustomCache = true;
    env.customCache = {
      async match(key) {
        const href = new URL(typeof key === 'string' ? key : key.url, base).href;
        if (!href.startsWith(url('models/'))) return undefined;
        const path = new URL(href).pathname.slice(base.pathname.length);
        // transformers.js suppresses match() exceptions and tries a raw fetch.
        // A miss response keeps it from requesting a removed, unchunked file.
        try {
          const blob = await file(run, path);
          if (blob) return response(blob);
          run.missing = path;
        } catch (e) { run.assetError ||= e; }
        return new Response(null, { status: 404 });
      },
      async put() { /* readFile persists validated local assets before returning them. */ },
    };
    const wasm = env.backends.onnx.wasm;
    wasm.numThreads = 1;
    wasm.wasmPaths = glue.href === url(ORT + '.mjs') ? url('vendor/') : { mjs: glue.href };
    const binary = await file(run, ORT + '.wasm');
    if (!binary) throw problem('NO_WASM', '缺少端侧模型的 WebAssembly 运行文件。');
    // Finish large transfers before entering the one-shot ORT initialization.
    if (!await file(run, MODEL_DIR + 'onnx/model_quantized.onnx')) throw problem('INTEGRITY', '缺少端侧模型权重文件。');
    wasm.wasmBinary = new Uint8Array(await binary.arrayBuffer());
    heartbeat(run);
    let result;
    try { result = await pipeline('feature-extraction', MODEL, { dtype: 'q8', device: 'wasm', local_files_only: true }); }
    catch (e) {
      // Backend initialization failure poisons this module instance. Keep that
      // fact even if reset() cancelled the load while ORT was initializing.
      const backendError = /no available backend|initializeWebAssembly|initWasm|WebAssembly.instantiate|backend.*init/i.test(e.message);
      if (!backendError) {
        check(run);
        if (run.assetError) throw run.assetError;
        if (run.missing || e instanceof SyntaxError) {
          throw problem('INTEGRITY', '模型数据缺失或无法解析，请删除本地数据后重新加载。', run.missing || e.message);
        }
      }
      ortFailure = problem('ORT_INIT', '模型运行引擎初始化失败，请刷新页面后重试。', e.message);
      throw ortFailure;
    } finally { wasm.wasmBinary = undefined; }
    if (run.controller.signal.aborted) { await result.dispose(); check(run); }
    extractor = result;
  }
  async function disposeModel(model) {
    await Promise.allSettled([...inferences]);
    vectors.clear();
    if (model) await model.dispose();
  }
  function load(onProgress, force = false) {
    if (cleaning) return cleaning.then(() => load(onProgress, force));
    if (state === 'off') return Promise.resolve(false);
    if (ortFailure) { lastError = describe(ortFailure); state = 'error'; publish(); return Promise.resolve(false); }
    if (current) {
      if (force && current.controller.signal.aborted) return current.job.then(() => load(onProgress, true));
      return current.job;
    }
    if (extractor && !force) return Promise.resolve(true);
    const previous = extractor;
    extractor = null;
    progress = { loaded: 0, total: 0 }; lastError = null; state = 'loading';
    const run = { controller: new AbortController(), sizes: new Map(), files: new Map(), queue: Promise.resolve(), nextStart: 0 };
    current = run;
    function report() { onProgress(Math.min(99, Math.round(100 * progress.loaded / (progress.total || 1)))); }
    if (typeof onProgress === 'function') root.addEventListener('embedchange', report);
    run.job = (async () => {
      try {
        if (previous) await disposeModel(previous);
        await init(run);
        check(run);
        state = 'ready'; lastError = run.warning || null;
        return true;
      } catch (err) {
        const e = run.controller.signal.reason || err;
        run.controller.abort(e);
        if (e.name !== 'AbortError') {
          state = 'error';
          lastError = describe(typeof e.code === 'string' ? e : problem('TIMEOUT', '模型下载中断或超时，请检查网络后重新加载。', e.message));
        }
        return false;
      } finally {
        clearTimeout(run.timer);
        await Promise.allSettled(run.files.values());
        if (typeof onProgress === 'function') root.removeEventListener('embedchange', report);
        if (state === 'ready' && typeof onProgress === 'function') onProgress(100);
        run.files.clear();
        current = null;
        publish();
      }
    })();
    publish();
    return run.job;
  }
  async function cachedBytes() {
    const sizes = new Map(Array.from(memory, ([key, value]) => [key, +value.headers.get('Content-Length')]));
    try {
      if (await root.caches.has(CACHE)) {
        const disk = await root.caches.open(CACHE);
        for (const key of await disk.keys()) {
          const value = await disk.match(key);
          if (value) sizes.set(key.url, +value.headers.get('Content-Length'));
        }
      }
    } catch { /* Private iframe: memory-only cache. */ }
    return Array.from(sizes.values()).reduce((sum, n) => sum + n, 0);
  }
  function reset() {
    if (cleaning) return cleaning;
    cleaning = (async () => {
      const run = current;
      if (run) {
        run.controller.abort();
        await run.job;
        await run.queue;
      }
      const previous = extractor;
      extractor = null;
      try { await disposeModel(previous); } catch { /* Cache deletion is independent of ORT disposal. */ }
      memory.clear();
      let storageError;
      for (const name of [CACHE, 'transformers-cache']) {
        try { await root.caches?.delete(name); } catch (e) { storageError = e; }
      }
      lastError = storageError ? describe(problem('NO_STORAGE', '浏览器限制了缓存访问，本页内存数据已清除。', storageError.message)) : null;
      progress = { loaded: 0, total: 0 };
      if (state !== 'off') state = 'idle';
    })().finally(() => { cleaning = null; publish(); });
    return cleaning;
  }
  function vec(texts) {
    const model = extractor;
    if (!model || cleaning) return Promise.reject(new Error('Embed not loaded'));
    const job = (async () => {
      const todo = [...new Set(texts.filter(t => !vectors.has(t)))];
      for (let i = 0; i < todo.length; i += 16) {
        const batch = todo.slice(i, i + 16);
        const out = await model(batch, { pooling: 'cls', normalize: true });
        const dim = out.dims[out.dims.length - 1];
        batch.forEach((t, j) => vectors.set(t, out.data.slice(j * dim, (j + 1) * dim)));
      }
      return texts.map(t => vectors.get(t));
    })();
    inferences.add(job);
    return job.finally(() => inferences.delete(job));
  }
  function cos(a, b) { // 向量已归一化
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
  }

  async function simMatrix(as, bs) {
    const va = await vec(as), vb = await vec(bs);
    return va.map((x) => vb.map((y) => cos(x, y)));
  }

  root.Embed = {
    load, reload: () => load(undefined, true), reset, cachedBytes, ready: () => state === 'ready' && !!extractor && !cleaning, vec, cos, simMatrix, MODEL,
    get state() { return state; }, get progress() { return { ...progress }; }, get lastError() { return lastError; },
  };
})(window);
