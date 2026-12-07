/* 端侧语义模块：bge-small-zh-v1.5（int8，24MB）+ transformers.js，全部自托管。
 * 只在浏览器本地计算“两段话是不是在说同一件事”，文本不出本机。
 * window.Embed = { load(onProgress) → Promise<boolean>, ready(), vec(texts) → Promise<Float32Array[]>, cos(a,b), simMatrix(as, bs) }
 */
(function (root) {
  'use strict';
  const MODEL = 'Xenova/bge-small-zh-v1.5';
  const TIMEOUT_MS = 20000;
  let extractor = null;
  let loading = null;
  const cache = new Map(); // text → Float32Array

  function base() { return new URL('./', document.baseURI).href; }

  async function init(onProgress) {
    const { pipeline, env } = await import(base() + 'vendor/transformers.min.js');
    env.allowRemoteModels = false;            // 绝不访问 HuggingFace
    env.allowLocalModels = true;
    env.localModelPath = base() + 'models/';
    env.backends.onnx.wasm.wasmPaths = base() + 'vendor/';
    env.backends.onnx.wasm.numThreads = 1;    // 无需跨源隔离头，部署更稳
    const files = {};
    extractor = await pipeline('feature-extraction', MODEL, {
      dtype: 'q8', device: 'wasm',
      progress_callback: (p) => {
        if (!onProgress || p.status !== 'progress' || !p.total) return;
        files[p.file] = [p.loaded, p.total];
        let l = 0, t = 0;
        for (const k in files) { l += files[k][0]; t += files[k][1]; }
        onProgress(Math.min(99, Math.round((l / t) * 100)));
      },
    });
    if (onProgress) onProgress(100);
    return true;
  }

  function load(onProgress) {
    if (extractor) return Promise.resolve(true);
    if (!loading) {
      const timer = new Promise((resolve) => setTimeout(() => resolve(false), TIMEOUT_MS));
      loading = Promise.race([init(onProgress).catch((e) => { console.warn('[Embed] 回退字面模式：', e && e.message); return false; }), timer])
        .then((ok) => { if (!ok) loading = null; return ok; });
    }
    return loading;
  }

  async function vec(texts) {
    if (!extractor) throw new Error('Embed not loaded');
    const todo = [...new Set(texts.filter((t) => !cache.has(t)))];
    for (let i = 0; i < todo.length; i += 16) {
      const batch = todo.slice(i, i + 16);
      const out = await extractor(batch, { pooling: 'cls', normalize: true });
      const dim = out.dims[out.dims.length - 1];
      batch.forEach((t, j) => cache.set(t, out.data.slice(j * dim, (j + 1) * dim)));
    }
    return texts.map((t) => cache.get(t));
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

  root.Embed = { load, ready: () => !!extractor, vec, cos, simMatrix, MODEL };
})(typeof window !== 'undefined' ? window : globalThis);
