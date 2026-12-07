// 看山闻闻 v2 · 真实度搜索 —— 前端编排（零依赖）。他人模块（Score/Corroborate/Embed/Kanshan3D/Votes）均 typeof 降级。
(function () {
  'use strict';
  const W = window;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const enc = encodeURIComponent;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pad = (n, k = 3) => String(n).padStart(k, '0');
  const r1 = (x) => Math.round(x * 10) / 10;
  const has = (o, k) => !!(o && typeof o[k] === 'function');

  // ---------- 常量 ----------
  const PARAMS = new URLSearchParams(location.search);
  const MOCK = PARAMS.has('mock');
  const MOCK_STATE = PARAMS.get('state') || ''; // 开发：empty | error | quota | nocred
  const CFG = {
    verifyTop: 3, expMin: 60, windowMax: 120,
    examples: [
      { tag: '深圳湾口岸', q: '深圳湾口岸过关要多久', slug: 'shenzhen-bay-port' },
      { tag: '深港通勤', q: '深港跨境通勤是什么体验', slug: 'shenzhen-hk-commute' },
      { tag: '港卡开户', q: '在深圳工作的人怎么开香港银行卡', slug: 'hk-bank-account' },
      { tag: '香港租房', q: '在香港租房是什么体验', slug: 'hk-renting' },
      { tag: '深圳租房', q: '深圳租房踩过哪些坑', slug: 'shenzhen-renting' },
      { tag: '考研二战', q: '考研二战是一种什么体验', slug: 'kaoyan-second-try' },
    ],
  };
  const ENGINE = { pool: '站内', zhihu: '站内', global: '全网', openalex: '论文', wayback: '快照' };
  const EXCLUDE = { self: '同一内容', same_author: '同作者', reprint: '转载 / 洗稿', same_upstream: '同源通稿' };
  const STATUS = { corroborated: '已印证', unverified: '未找到印证', conflict: '存疑' };
  const SORTS = [['orig', '原始', 'RAW'], ['algo', '真实度·算法', 'ALGO'], ['human', '真实度·真人', 'HUMAN']];

  const st = { run: 0, q: '', items: [], ev: {}, sort: 'algo', source: 'live', phase: 'idle', embed: 'off', sel: {}, open: {}, extras: {} };

  // ---------- 顶栏 / 页签 ----------
  function sys(txt, cls = '') { $('#sysTxt').textContent = txt; $('#sys').className = 'sys mono ' + cls; }
  function showTab(id) {
    $$('.tab').forEach((x) => { const on = x.dataset.tab === id; x.classList.toggle('active', on); x.setAttribute('aria-selected', on); });
    $$('.panel').forEach((p) => p.classList.toggle('active', p.id === id));
    if (id === 'about') renderAbout();
  }
  $$('.tab').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

  // ---------- 刘看山（3D 优先，GIF/静态图降级） ----------
  const KS = (() => {
    const canvas = $('#ks3d'), img = $('#ksImg');
    const reduce = W.matchMedia && W.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let inst = null;
    try {
      if (W.Kanshan3D && has(W.Kanshan3D, 'mount') && (!has(W.Kanshan3D, 'supported') || W.Kanshan3D.supported())) {
        if (!reduce) inst = W.Kanshan3D.mount(canvas, { state: 'idle', poster: img }); // GIF 作加载动画，3D 就绪后无缝切换
      }
    } catch (e) { inst = null; }
    if (!inst) { canvas.hidden = true; img.hidden = false; if (reduce) img.src = './kanshan.png'; }
    function set(state, say) {
      try { inst && inst.setState(state); } catch (e) { /* 忽略 */ }
      $('#ksState').textContent = 'STATE · ' + state.toUpperCase();
      $('.ks').dataset.state = state;
      if (say) $('#bubble').innerHTML = say;
    }
    const flyTo = (el) => { try { inst && has(inst, 'flyTo') && inst.flyTo(el); } catch (e) { /* 忽略 */ } };
    return { set, flyTo };
  })();

  // ---------- 示例 ----------
  const symbols = $('#exampleSymbols');
  const sprite = symbols.childElementCount ? '' : symbols.dataset.inlineSymbols;
  const exampleArt = ['port', 'rail', 'bank', 'tower', 'key', 'books'];
  $('#examples').innerHTML = CFG.examples.map((e, i) =>
    `<button class="example" type="button" data-q="${esc(e.q)}" title="${esc(e.q)}">
      <svg class="file-art" viewBox="0 0 80 60" aria-hidden="true"><use href="${sprite}#${exampleArt[i]}"/></svg>
      <span class="file-copy"><span class="file-ref mono">Q-${pad(i + 1)} <i></i> ${esc(e.tag)}</span>
      <strong>${esc(e.q)}？</strong><span class="short-tag">${esc(e.tag)}</span></span>
      <span class="file-arrow" aria-hidden="true">↗</span></button>`).join('');
  $$('.example').forEach((b) => b.addEventListener('click', () => { $('#q').value = b.dataset.q; run(b.dataset.q); }));
  $('#form').addEventListener('submit', (e) => { e.preventDefault(); run($('#q').value); });

  // ---------- 数据访问 ----------
  async function getJSON(url) {
    const ctrl = new AbortController();
    const r = await W.Net.fetch(url, { headers: { Accept: 'application/json' }, signal: ctrl.signal }, {
      async onRetry(response) {
        // The backend explicitly directs this search to an offline snapshot.
        if (response.status !== 503 || !url.startsWith('./api/search?')) return;
        const body = await response.json().catch(() => null);
        if (body?.degrade === 'snapshot') ctrl.abort(Object.assign(new Error(body.error), { status: 503 }));
      },
    });
    let d = null;
    try { d = await r.json(); } catch (e) { /* 非 JSON */ }
    if (!r.ok) { const err = new Error((d && d.error) || 'HTTP ' + r.status); err.status = r.status; err.data = d; throw err; }
    return d;
  }
  const fail = (status, msg) => Promise.reject(Object.assign(new Error(msg), { status }));
  const api = {
    search(q) {
      if (!MOCK) return getJSON('./api/search?q=' + enc(q));
      if (MOCK_STATE === 'nocred') return fail(503, '未配置知乎开放平台凭证');
      if (MOCK_STATE === 'quota') return fail(429, '今日知乎开放平台额度已用完');
      if (MOCK_STATE === 'error') return fail(0, 'Failed to fetch');
      return sleep(600).then(() => getJSON('./mock/search.json')).then((d) => (MOCK_STATE === 'empty' ? { query: q, items: [] } : d));
    },
    verify(q, id) {
      if (MOCK) return sleep(900).then(() => getJSON(`./mock/verify-${enc(id)}.json`));
      return getJSON(`./api/verify?q=${enc(q)}&id=${enc(id)}`);
    },
    extras(q, id) { return MOCK ? Promise.resolve(null) : getJSON(`./api/extras?q=${enc(q)}&id=${enc(id)}`).catch(() => null); },
    async snapshot(q) {
      const ex = CFG.examples.find((e) => e.q === q);
      if (MOCK) return MOCK_STATE === 'error' ? fail(404, 'no snapshot') : getJSON('./mock/search.json');
      if (!ex) throw new Error('no snapshot'); // 只有示例问题有预热快照
      return getJSON(`./snapshots/${ex.slug}.json`);
    },
  };

  // ---------- 计分（与服务端同一份 shared/score.js；缺失时本地兜底同一公式） ----------
  function ensureItem(it, i) {
    const out = { ...it, id: String(it.id != null ? it.id : it.url || i), rank: it.rank != null ? it.rank : i, rel: +it.rel || 0, claims: it.claims || [] };
    if (out.E == null || !out.parts || !out.spans) {
      const a = W.Signals ? W.Signals.analyze(out.text || '') : { score: 0, parts: [], spans: [] };
      if (out.E == null) out.E = a.score;
      out.parts = out.parts || a.parts; out.spans = out.spans || a.spans;
    }
    out.tpl = templatePts(out);
    return out;
  }
  // 模板/套话扣掉的分（把负项从 logit 中移除后 E 的回升量），用于分环“模板”段
  function templatePts(it) {
    const ps = (it.parts || []).filter((p) => Number.isFinite(p.contrib));
    if (!ps.length) return 0;
    const raw = ps.reduce((s, p) => s + p.contrib, 0);
    const neg = ps.filter((p) => p.contrib < 0 && p.id !== 'nofirst').reduce((s, p) => s + p.contrib, 0);
    const sig = (x) => 100 / (1 + Math.exp(-(x - 3.2) / 1.8));
    return Math.max(0, Math.round(sig(raw - neg) - sig(raw)));
  }
  function localFinal(o) {
    const c = (x) => Math.min(1, Math.max(0, +x || 0));
    const parts = [
      { id: 'E', label: '亲历信号', pts: +o.E || 0, max: 100, reason: '规则信号', evidence: [] },
      { id: 'corr', label: '独立印证', pts: r1(15 * c(o.corr)), max: 15, reason: `Corr=${r1(c(o.corr))}`, evidence: [] },
      { id: 'contra', label: '冲突扣分', pts: r1(-12 * c(o.contra)), max: 0, reason: `Contra=${r1(c(o.contra))}`, evidence: [] },
      { id: 'copy', label: '抄袭/转载', pts: o.copy ? -10 : 0, max: 0, reason: o.copy ? '与他人内容高度重合' : '未发现', evidence: [] },
    ];
    const sum = parts.reduce((s, p) => s + p.pts, 0), total = Math.min(100, Math.max(0, sum));
    if (total !== sum) parts.push({ id: 'clamp', label: '截断到 0–100', pts: r1(total - sum), max: 0, reason: '', evidence: [] });
    const badges = o.n >= 1 ? [{ id: 'corroborated', label: `被 ${o.n} 个独立来源印证` }] : [];
    if (c(o.contra) >= 0.5) badges.push({ id: 'doubt', label: '存疑' });
    return { total: r1(total), parts, modelPts: r1(Math.min(20, 15 * (c(o.corr) - c(o.corrLexical != null ? o.corrLexical : o.corr)))), badges };
  }
  function score(it) {
    const rec = st.ev[it.id], ev = rec && rec.evidence;
    const human = W.Votes ? W.Votes.agg(it.url) : {};
    const input = {
      E: it.E, parts: it.parts, corr: ev ? +ev.corr || 0 : 0, corrLexical: ev ? (ev.corrLexical != null ? +ev.corrLexical : +ev.corr || 0) : 0,
      contra: ev ? +ev.contra || 0 : 0, copy: ev ? ev.copy : 0, llm: (ev && ev.llm) || 0, n: ev ? ev.independentCount || 0 : 0, human,
    };
    let s;
    try { s = W.Score && has(W.Score, 'finalScore') ? W.Score.finalScore(input) : localFinal(input); } catch (e) { s = localFinal(input); }
    it.s = s;
    it.R = W.Score && has(W.Score, 'rankKey') ? W.Score.rankKey(s.total, it.rel) : 0.7 * s.total + 30 * it.rel;
    it.H = W.Votes ? W.Votes.human(it.url) : { status: 'pending', n: 0, score: null };
    return s;
  }
  const scoreAll = () => st.items.forEach(score);
  const byAlgo = (a, b) => b.R - a.R;
  const byOrig = (a, b) => a.rank - b.rank;
  const byHuman = (a, b) => ((b.H.status === 'ok') - (a.H.status === 'ok')) || ((b.H.score || 0) - (a.H.score || 0)) || byAlgo(a, b);
  const sorted = (mode = st.sort) => [...st.items].sort(mode === 'orig' ? byOrig : mode === 'human' ? byHuman : byAlgo);
  const verifiedExp = (it) => it.E >= CFG.expMin && st.ev[it.id] && st.ev[it.id].evidence && (st.ev[it.id].evidence.independentCount || 0) >= 1;

  // ---------- 主流程 ----------
  async function run(q) {
    q = String(q || '').trim().slice(0, 60);
    if (!q) { $('#q').focus(); return; }
    const token = ++st.run;
    Object.assign(st, { q, items: [], ev: {}, source: 'live', phase: 'search', sel: {}, open: {}, extras: {} });
    const u = new URL(location.href); u.searchParams.set('q', q); history.replaceState(null, '', u);
    $('#search').classList.add('searched');
    banner(null); $('#toolbar').hidden = true; $('#pick').hidden = true; closeDrawer();
    $('#results').innerHTML = skeleton();
    $$('.example').forEach((b) => b.classList.toggle('on', b.dataset.q === q));
    KS.set('sniff', '嗅嗅……先在知乎里找找<b>走过这条路的人</b>。');
    sys('SEARCHING · 2 QUERIES', 'busy');

    let data;
    try {
      data = await api.search(q);
    } catch (err) {
      if (token !== st.run) return;
      const kind = err.status === 503 ? 'nocred' : err.status === 429 ? 'quota' : err.status === 404 ? 'static' : 'error';
      try { data = await api.snapshot(q); st.source = 'snapshot'; banner(kind, true); } catch (e2) {
        banner(kind, false); renderFailure(kind); KS.set('idle', kind === 'quota' ? '今天闻得太多啦，额度用完了。先试试示例问题吧。' : '呜……这次没闻到。换个问法，或者先试试示例问题。');
        sys(kind === 'quota' ? 'QUOTA · EXHAUSTED' : kind === 'nocred' ? 'NO CREDENTIAL' : 'LINK · DOWN', 'err');
        return;
      }
    }
    if (token !== st.run) return;
    if (MOCK && st.source === 'live') st.source = 'mock';
    st.q = data.query || q;
    st.items = (data.items || []).map(ensureItem);
    if (data.evidence) Object.keys(data.evidence).forEach((id) => { st.ev[id] = { evidence: data.evidence[id], state: 'done', mode: 'lexical' }; });
    if (!st.items.length) { renderEmpty(); KS.set('idle', '这个问题下没闻到内容。换个更口语的问法试试，比如加上“我”“当时”。'); sys('NO RESULT', ''); return; }
    scoreAll(); render();
    await verifyTop(token);
    if (token !== st.run) return;
    st.phase = 'done'; scoreAll(); render(); renderPick();
    sys(st.source === 'snapshot' ? 'SNAPSHOT · OFFLINE' : 'DONE · ' + st.items.length + ' FILES', 'ok');
    if (W.Embed?.ready()) refreshSemantic();
  }

  async function verifyTop(token) {
    st.phase = 'verify';
    const top = sorted('algo').slice(0, CFG.verifyTop);
    for (let i = 0; i < top.length; i++) {
      const it = top[i];
      if (st.ev[it.id] && st.ev[it.id].state === 'done') continue;
      st.ev[it.id] = { state: 'loading' };
      updateCard(it);
      KS.set('run', `去别处核对第 <b>${i + 1}</b>/${top.length} 条：<br/>“${esc((it.claims[0] && it.claims[0].text || it.title).slice(0, 28))}…”`);
      sys(`VERIFYING · ${i + 1}/${top.length}`, 'busy');
      if (st.source === 'snapshot' && !MOCK) { st.ev[it.id] = { state: 'error', error: '快照中无该条证据' }; updateCard(it); continue; }
      try {
        const d = await api.verify(st.q, it.id);
        if (token !== st.run) return;
        st.ev[it.id] = { evidence: d.evidence || d, state: 'done', mode: 'lexical' };
        api.extras(st.q, it.id).then((x) => { if (x && token === st.run) { st.extras[it.id] = x; } });
      } catch (err) {
        if (token !== st.run) return;
        st.ev[it.id] = { state: 'error', error: err.status === 429 ? '额度不足，仅召回池互证' : '印证暂不可用' };
      }
      score(it); updateCard(it); renderToolbar();
    }
  }

  // ---------- 端侧语义（bge-small-zh）：后台加载，加载失败/超时 → 字面模式 ----------
  const modelDialog = $('#modelDialog');
  const labels = { off: '已关闭端侧模型', idle: '模型尚未加载', loading: '模型加载中', ready: '语义模式已启用', error: '端侧模型未就绪' };
  const reasons = {
    off: '当前页面已关闭语义模式，可以继续使用字面搜索。',
    idle: '点击重新加载，可在本机启用语义印证。',
    loading: '正在下载并校验模型，完成后会自动更新搜索结果。现在即可使用字面搜索。',
    ready: '模型在本机比较断言与来源，回答文本留在浏览器中。',
    error: '当前使用字面搜索。请检查网络后重新加载。',
  };
  let previousState, cacheCheck = 0, modelBusy = false, autoModel = true;
  async function showCache() {
    const seq = ++cacheCheck;
    const size = await W.Embed.cachedBytes();
    if (seq === cacheCheck && modelDialog.open) {
      $('#modelCache').textContent = '已缓存模型数据 · ' + (size ? (size / 1048576).toFixed(1) + ' MiB' : '0 B');
    }
  }
  function modelBar() {
    const engine = W.Embed;
    if (!engine) return;
    const state = engine.state, changed = state !== previousState;
    previousState = st.embed = state;
    const p = engine.progress;
    const pct = state === 'ready' ? 100 : Math.min(99, Math.round(p.loaded / (p.total || 1) * 100));
    const box = $('#model');
    box.hidden = false;
    box.className = 'model' + (state === 'ready' ? ' ok' : state === 'error' ? ' fail' : '');
    $('#modelTxt').textContent = state === 'loading' ? '端侧模型 ' + pct + '% · 字面搜索可用' : labels[state];
    $('#modelBar').style.width = pct + '%';
    if (modelDialog.open) {
      $('#modelStatus').textContent = labels[state] + (state === 'loading' ? ' · ' + pct + '%' : '');
      $('#modelReason').textContent = engine.lastError?.message || reasons[state];
      $('#modelReload').disabled = modelBusy || state === 'loading' || state === 'off';
      $('#modelReset').disabled = modelBusy;
      if (changed) showCache();
    }
    if (changed && state === 'idle' && st.items.length) {
      for (const rec of Object.values(st.ev)) {
        if (rec.lexical) { rec.evidence = rec.lexical; delete rec.lexical; }
        rec.mode = 'lexical';
      }
      scoreAll(); render();
      if (st.phase === 'done') renderPick();
    } else if (changed && st.items.length) renderToolbar();
    if (changed && state === 'ready') refreshSemantic();
  }
  $('#model').addEventListener('click', () => { modelDialog.showModal(); modelBar(); showCache(); });
  $('#modelClose').addEventListener('click', () => modelDialog.close());
  modelDialog.addEventListener('close', () => $('#model').focus());
  $('#modelReload').addEventListener('click', () => { W.Embed.reload(); });
  $('#modelReset').addEventListener('click', async () => {
    autoModel = false; modelBusy = true; modelBar();
    try { await W.Embed.reset(); }
    finally { modelBusy = false; modelBar(); showCache(); $('#modelReload:enabled')?.focus(); }
  });
  W.addEventListener('embedchange', modelBar);
  W.addEventListener('embedcachechange', () => { if (modelDialog.open) showCache(); });
  let semanticRun = null;
  async function refreshSemantic() {
    const token = st.run;
    if (st.phase !== 'done' || semanticRun === token || !W.Embed?.ready()) return;
    semanticRun = token;
    try {
      await applySemantic(token);
      if (token === st.run && W.Embed.ready()) { scoreAll(); render(); renderPick(); }
    } finally { if (semanticRun === token) semanticRun = null; }
  }
  async function applySemantic(token) {
    for (const it of st.items) {
      const rec = st.ev[it.id];
      if (!rec || rec.state !== 'done' || !rec.evidence || rec.mode === 'semantic') continue;
      try {
        const lexical = rec.evidence;
        const ev = { ...lexical, claims: lexical.claims.map(c => ({ ...c, sources: (c.sources || []).map(s => ({ ...s })) })) };
        const pairs = [];
        ev.claims.forEach((c) => (c.sources || []).forEach((s) => pairs.push([c, s])));
        if (!pairs.length) { rec.mode = 'semantic'; continue; }
        const claimTxt = (c) => (it.claims.find((x) => x.id === c.claimId) || {}).text || '';
        const texts = [...new Set(pairs.flatMap(([c, s]) => [claimTxt(c), (s.window || s.snippet || '').slice(0, CFG.windowMax)]))];
        const vecs = await W.Embed.vec(texts);
        if (token !== st.run || !W.Embed.ready()) return;
        const V = new Map(texts.map((t, i) => [t, vecs[i]]));
        const sem = new Map();
        pairs.forEach(([c, s]) => {
          const cs = W.Embed.cos(V.get(claimTxt(c)), V.get((s.window || s.snippet || '').slice(0, CFG.windowMax)));
          sem.set(`${s.url}${c.claimId}`, cs);
          s.sem = cs;
        });
        rec.lexical = lexical;
        rec.evidence = recompute(it, ev, sem);
        rec.mode = 'semantic';
        score(it); updateCard(it);
      } catch (e) { rec.mode = 'lexical'; }
    }
  }
  // 用 shared/corroborate.js 在浏览器重算（候选 = 服务端已筛独立来源，保留簇号与排除列表）
  function recompute(it, ev, sem) {
    if (!W.Corroborate || !has(W.Corroborate, 'corroborate')) return ev;
    const seen = new Map();
    ev.claims.forEach((c) => (c.sources || []).forEach((s) => { if (!seen.has(s.url)) seen.set(s.url, { ...s, text: s.window || s.snippet || '' }); }));
    const cands = [...seen.values()];
    const full = new Map(st.items.map((x) => [x.url, x]));
    const analyze = (t) => { const src = cands.find((c) => c.text === t); const f = src && full.get(src.url); return f ? { score: f.E, parts: f.parts, spans: f.spans } : W.Signals.analyze(t); };
    const out = W.Corroborate.corroborate(it, it.claims, cands, { filterIndependent: (t, c) => ({ kept: c, excluded: [], clusters: [] }), analyze, sem });
    if (!out || !Array.isArray(out.claims) || out.corr < ev.corr) {
      // 语义只能补强：若窗口重算低于服务端（摘录较短），保留服务端字面结果，仅标注语义分
      return { ...ev, corrLexical: ev.corrLexical != null ? ev.corrLexical : ev.corr };
    }
    // 搬运与冲突以服务端全量判定为准（浏览器只拿到命中窗口，不能据此撤销扣分）
    return { ...out, copy: ev.copy, contra: Math.max(out.contra || 0, ev.contra || 0), corrLexical: ev.corrLexical != null ? ev.corrLexical : ev.corr, excluded: ev.excluded, calls: ev.calls, papers: ev.papers, firstSeen: ev.firstSeen };
  }

  // ---------- 渲染：状态 ----------
  function banner(kind, snap) {
    const b = $('#banner');
    if (!kind) { b.hidden = true; return; }
    const T = {
      nocred: ['NO CREDENTIAL · E-503', '服务端未配置知乎开放平台凭证'],
      quota: ['QUOTA EXHAUSTED · E-429', '今日知乎开放平台额度已用完'],
      error: ['LINK DOWN · E-502', '知乎搜索暂时不可用'],
      static: ['STATIC PREVIEW', '这是静态预览版（无后端，不消耗知乎开放平台额度）'],
    }[kind];
    b.hidden = false; b.className = 'banner ' + (snap ? 'snap' : 'err');
    b.innerHTML = `<span class="stamp mono">${snap ? 'OFFLINE SNAPSHOT' : T[0]}</span>
      <span>${esc(T[1])}${snap ? '，以下是<b>离线快照</b>（预热时完整检索与印证，证据可溯源）。' : '。可以先点上方示例问题（离线快照），或去试试「人味自检」。'}</span>
      ${snap ? '' : '<button class="ghost sm" id="retry">重试</button>'}`;
    const r = $('#retry'); if (r) r.onclick = () => run(st.q);
  }
  function renderFailure(kind) {
    const T = { nocred: '凭证未配置', quota: '额度已用完', error: '网络或服务异常', static: '静态预览版只能演示示例问题' }[kind];
    $('#results').innerHTML = `<div class="void"><div class="label mono">FILE NOT FOUND · ${kind.toUpperCase()}</div><h3>${esc(T)}，这个问题暂时无法实时检索</h3><p>6 个示例问题有离线快照，断网也能完整演示。</p></div>`;
  }
  function renderEmpty() {
    $('#toolbar').hidden = true;
    $('#results').innerHTML = `<div class="void"><div class="label mono">0 FILES · EMPTY</div><h3>没有找到相关回答</h3><p>换个更口语、更具体的问法试试，比如“我当时……”“去年……”。</p></div>`;
  }
  const skeleton = () => Array.from({ length: 3 }, (_, i) => `<div class="card skel" aria-hidden="true"><div class="card-head mono"><span>X-${pad(i + 1)}</span><span>LOADING</span></div><div class="card-body"><div class="ring-s"></div><div class="lines"><i></i><i></i><i class="s"></i></div></div></div>`).join('');

  function renderToolbar() {
    const tb = $('#toolbar');
    tb.hidden = false;
    const top5 = (arr) => arr.slice(0, 5).filter(verifiedExp).length;
    const x = top5(sorted('orig')), y = top5(sorted('algo'));
    const pending = st.phase !== 'done';
    const mode = st.embed === 'ready' ? ['sem', '端侧语义模式'] : st.embed === 'loading' ? ['wait', '语义模型加载中'] : ['lex', '字面模式'];
    const src = { live: '实时检索', snapshot: '离线快照', mock: '模拟数据' }[st.source];
    tb.innerHTML = `
      <div class="seg" role="group" aria-label="排序">${SORTS.map(([k, l, m]) => `<button data-sort="${k}" aria-pressed="${st.sort === k}" class="${st.sort === k ? 'on' : ''}"><span>${l}</span><span class="mono">${m}</span></button>`).join('')}</div>
      <div class="cmp"><span class="label mono">排序对比</span><span>前 5 条中的印证亲历 <b>${x}</b><i class="arrow">→</i><b class="up">${y}</b>${pending ? '<em class="mono">核对中…</em>' : ''}</span></div>
      <div class="tags"><span class="tag mono ${mode[0]}">${mode[1]}</span><span class="tag mono">${src}</span><span class="tag mono">${st.items.length} 条回答</span></div>`;
    $$('.seg button', tb).forEach((b) => b.addEventListener('click', () => { st.sort = b.dataset.sort; render(); }));
  }

  function render() {
    renderToolbar();
    const list = sorted();
    $('#results').innerHTML = list.map((it, i) => card(it, i)).join('') +
      '<p class="fine mono">BASED ON OPEN-PLATFORM EXCERPTS · 未印证 ≠ 假 · 印证的是经历与可核对细节，不证明作者身份</p>';
    if (st.sort === 'human' && list.every((x) => x.H.status !== 'ok')) KS.set('idle', '真人评价还不够，每条至少 3 人评价后才排序。你可以先投出有理由的一票。');
    else if (st.phase === 'search') KS.set('sniff', `闻到 <b>${st.items.length}</b> 条内容，正在挑最像亲历的……`);
  }

  // ---------- 渲染：卡片 ----------
  function ring(it) {
    const s = it.s, R = 26, C = 2 * Math.PI * R;
    const pt = (id) => ((s.parts.find((p) => p.id === id) || {}).pts || 0);
    const corr = Math.max(0, pt('corr')), lost = -(pt('contra') + pt('copy'));
    const segs = [['exp', Math.max(0, s.total - corr)], ['cor', Math.min(corr, s.total)], ['con', lost], ['tpl', it.tpl]];
    let off = 0;
    const arcs = segs.map(([k, v]) => {
      v = Math.max(0, Math.min(v, 100 - off));
      const len = (v / 100) * C, a = `<circle class="seg-${k}" r="${R}" cx="32" cy="32" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off / 100 * C}"/>`;
      off += v; return v ? a : '';
    }).join('');
    const tip = `亲历 ${Math.round(segs[0][1])} · 印证 +${r1(corr)} · 冲突/搬运 −${r1(lost)} · 模板 −${it.tpl}`;
    return `<div class="ring" title="${tip}"><svg viewBox="0 0 64 64" aria-hidden="true"><circle class="track" r="${R}" cx="32" cy="32"/>${arcs}</svg><b>${Math.round(s.total)}</b><span class="mono">VERITAS</span></div>`;
  }
  function badges(it) {
    const rec = st.ev[it.id];
    const out = (it.s.badges || []).map((b) => `<span class="badge b-${esc(b.id)}">${esc(b.label)}</span>`);
    if (rec && rec.state === 'done' && !(rec.evidence.independentCount > 0)) out.push('<span class="badge b-none">未找到印证</span>');
    if (it.E >= CFG.expMin) out.unshift('<span class="badge b-exp">亲历</span>');
    return out.join('');
  }
  function textHtml(it) {
    const text = it.text || '';
    const ev = st.ev[it.id] && st.ev[it.id].evidence;
    const stat = (cid) => { const c = ev && ev.claims.find((x) => x.claimId === cid); return c ? c.status : ''; };
    const claims = (it.claims || []).filter((c) => c.end > c.start && text.slice(c.start, c.end) === c.text).sort((a, b) => a.start - b.start);
    const hl = (a, b) => {
      const seg = text.slice(a, b);
      if (!W.Signals) return esc(seg);
      const spans = (it.spans || []).filter((s) => s.start >= a && s.end <= b).map((s) => ({ ...s, start: s.start - a, end: s.end - a }));
      return W.Signals.highlight(seg, spans);
    };
    let pos = 0, out = '';
    claims.forEach((c) => {
      if (c.start < pos) return;
      out += hl(pos, c.start) + `<mark class="claim ${stat(c.id)}" id="cl-${esc(it.id)}-${esc(c.id)}" title="断言 ${esc(c.id)} · ${c.type === 'fact' ? '事实型' : '亲历型'}">${hl(c.start, c.end)}</mark>`;
      pos = c.end;
    });
    return out + hl(pos, text.length);
  }
  function why(it) {
    const s = it.s, rec = st.ev[it.id];
    const ev = rec && rec.evidence;
    const signals = (it.parts || []).filter((p) => p.contrib).slice(0, 6).map((p) => `<span class="sgc ${p.contrib > 0 ? 'pos' : 'neg'}">${esc(p.label)} ${p.contrib > 0 ? '+' : ''}${p.contrib}</span>`).join('');
    const go = (p) => {
      if (p.id === 'E') return `<button class="jump" data-jump="sig">原文高亮 ↧</button>`;
      if ((p.id === 'corr' || p.id === 'contra' || p.id === 'copy') && ev) return `<button class="jump" data-jump="drawer">证据档案 ↗</button>`;
      return '';
    };
    const rows = s.parts.map((p) => `<tr class="${p.pts < 0 ? 'neg' : p.pts > 0 ? 'pos' : ''}"><td>${esc(p.label)}</td><td class="num mono">${p.pts > 0 ? '+' : ''}${r1(p.pts)}</td><td class="num mono dim">${p.max ? '/' + p.max : '—'}</td><td class="rsn">${esc(p.reason || '')}${p.id === 'E' && signals ? `<div class="sigs">${signals}</div>` : ''}</td><td>${go(p)}</td></tr>`).join('');
    const mode = rec && rec.mode === 'semantic' ? '端侧语义模式' : '字面模式';
    return `<div class="why-panel">
      <div class="label mono">SCORE BREAKDOWN · Σ = ${r1(s.total)}</div>
      <table>${rows}<tr class="sum"><td>合计</td><td class="num mono">${r1(s.total)}</td><td class="num mono dim">/100</td><td class="rsn">各项之和 = 总分（限定 0–100）</td><td></td></tr></table>
      <div class="model-pts"><span class="mono">MODEL CONTRIBUTION</span> 模型贡献 <b>${r1(s.modelPts || 0)}</b> / 20 <span class="dim">· ${mode}${!ev ? ' · 尚未交叉印证（仅 Top-3 实时印证）' : ''}</span></div>
    </div>`;
  }
  function voteBox(it) {
    const R = W.Votes ? W.Votes.REASONS : [];
    const my = W.Votes && W.Votes.mine(it.url);
    const H = it.H;
    const chip = (r) => `<label class="vchip ${r.stance}"><input type="radio" name="v-${esc(it.id)}" value="${r.id}" ${my && my.reason === r.id ? 'checked' : ''}/><span>${r.label}</span></label>`;
    const quote = st.sel[it.id] || (my && my.quotes && my.quotes[0]) || '';
    return `<div class="vote" id="vote-${esc(it.id)}" role="region" aria-label="有理由评价">
      <div class="vote-head"><div><span class="label mono">REASONED VOTE</span><strong>有理由赞同 / 反对</strong></div>
        <button type="button" class="vote-close x" aria-label="关闭评价">×</button></div>
      <div class="vrow"><span class="vk up">赞同</span>${R.filter((r) => r.stance === 'up').map(chip).join('')}</div>
      <div class="vrow"><span class="vk down">反对</span>${R.filter((r) => r.stance === 'down').map(chip).join('')}</div>
      <div class="vquote ${quote ? 'has' : ''}"><span class="mono">QUOTE</span><span class="qt">${quote ? '“' + esc(quote) + '”' : '在上方原文中选中文字，自动带入划线'}</span>${quote ? '<button class="qx" aria-label="清除划线">×</button>' : ''}</div>
      <div class="vrow2"><input class="vcomment" aria-label="评价理由（可选）" maxlength="140" placeholder="一句理由（可选）" value="${esc((my && my.comment) || '')}"/><button class="primary vsubmit">${my ? '更新评价' : '提交'}</button></div>
      <div class="vfoot"><span>真人分 <b>${H.status === 'ok' ? H.score : '待更多评价'}</b>${H.status === 'ok' ? '' : ` <span class="dim">（${H.n || 0}/3 人）</span>`}</span><span class="vmsg dim">${my ? '已保存在本机' : '与算法分分开展示、分开排序'}</span></div>
    </div>`;
  }
  function card(it, i) {
    const rec = st.ev[it.id] || {};
    const ev = rec.evidence;
    const state = rec.state === 'loading' ? ['verifying', '正在核对…'] : rec.state === 'done' ? ['verified', rec.mode === 'semantic' ? '已核对 · 语义' : '已核对 · 字面'] : rec.state === 'error' ? ['vfail', esc(rec.error)] : ['', '亲历信号'];
    const date = it.editTime ? new Date(it.editTime * (it.editTime < 1e12 ? 1000 : 1)).toISOString().slice(0, 10) : '';
    const range = ev && ev.claims.map((c) => c.range && (c.range.text || c.range.label)).find(Boolean);
    const open = st.open[it.id] || {};
    const author = it.author || '匿名作者';
    const kind = it.engine === 'global' ? '全网来源' : /^article$/i.test(it.contentType) ? '知乎专栏作者' : '知乎答主';
    const commentCount = it.commentCount ?? it.comments;
    const hasComments = Number.isInteger(commentCount) && commentCount >= 0;
    return `<article class="card ${state[0]} ${open.why ? 'why-open' : ''} ${open.vote ? 'vote-open' : ''} ${open.more ? 'more-open' : ''}" data-id="${esc(it.id)}">
      <div class="card-body">
        <div class="byline">
          <span class="avatar" aria-hidden="true">${esc(Array.from(author)[0])}</span>
          <div class="attribution"><strong>${esc(author)}</strong><span>${kind}${date ? ' · ' + date : ''}</span></div>
          <div class="file-id mono">X-${pad(it.rank + 1)}<span class="st">${state[1]}</span></div>
        </div>
        <div class="answer-head"><div><h3>${esc(it.title)}</h3><div class="badges">${badges(it)}</div></div>${ring(it)}</div>
        <div class="meta">原始第 ${it.rank + 1}${it.rel < 0.25 ? ' · <span class="off">与问题相关度较低</span>' : ''}${st.sort !== 'algo' ? ` · 算法第 ${sorted('algo').indexOf(it) + 1}` : ''}</div>
        <div class="text" lang="zh">${textHtml(it)}</div>
        <button class="more" aria-expanded="${!!open.more}">${open.more ? '收起 ∧' : '阅读全文 ∨'}</button>
        ${range ? `<div class="range"><span class="mono">经验区间</span>${esc(range)}</div>` : ''}
        <div class="actions">
          <a class="agree" href="${esc(it.url)}" target="_blank" rel="noopener" title="在原文查看赞同"><span aria-hidden="true">▲</span> 赞同 ${esc(it.votes ?? '—')}</a>
          <a class="comments" href="${esc(it.url)}" target="_blank" rel="noopener" title="${hasComments ? '到原文查看评论' : '平台未提供评论数，可到原文查看'}">评论 ${hasComments ? commentCount : '—'}</a>
          <a class="zh" href="${esc(it.url)}" target="_blank" rel="noopener">${it.engine === 'global' ? '打开来源' : '去知乎读原文'} ↗</a>
          <button class="why" aria-expanded="${!!open.why}">为什么是 ${Math.round(it.s.total)} 分</button>
          ${ev ? '<button class="ev-open">证据档案</button>' : ''}
          <button class="vote-open" aria-controls="vote-${esc(it.id)}" aria-expanded="${!!open.vote}">有理由赞同 / 反对</button>
        </div>
        <div class="vote-anchor">${voteBox(it)}</div>
        ${why(it)}
      </div>
    </article>`;
  }
  function updateCard(it) {
    const el = $(`.card[data-id="${CSS.escape(it.id)}"]`);
    if (!el) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = card(it, 0);
    el.replaceWith(tmp.firstElementChild);
  }

  // 卡片交互（事件委托）
  $('#results').addEventListener('click', (e) => {
    const cardEl = e.target.closest('.card'); if (!cardEl || cardEl.classList.contains('skel')) return;
    const id = cardEl.dataset.id, it = st.items.find((x) => x.id === id);
    const o = (st.open[id] = st.open[id] || {});
    const t = e.target.closest('button, input, label') || e.target;
    if (t.matches('.why')) { o.why = !o.why; cardEl.classList.toggle('why-open', o.why); t.setAttribute('aria-expanded', o.why); }
    else if (t.matches('.more')) { o.more = !o.more; cardEl.classList.toggle('more-open', o.more); t.setAttribute('aria-expanded', o.more); t.textContent = o.more ? '收起 ∧' : '阅读全文 ∨'; }
    else if (t.matches('.vote-open, .vote-close')) { o.vote = !o.vote; cardEl.classList.toggle('vote-open', o.vote); $('.actions .vote-open', cardEl).setAttribute('aria-expanded', o.vote); }
    else if (t.matches('.ev-open') || t.matches('[data-jump="drawer"]')) openDrawer(it);
    else if (t.matches('[data-jump="sig"]')) { o.more = true; cardEl.classList.add('more-open'); $('.more', cardEl).setAttribute('aria-expanded', 'true'); $('.more', cardEl).textContent = '收起 ∧'; const m = $('mark.claim, mark.sig', cardEl); if (m) flash(m); }
    else if (t.matches('.qx')) { st.sel[id] = ''; delete st.sel[id]; refreshQuote(cardEl, ''); }
    else if (t.matches('.vsubmit')) submitVote(it, cardEl);
  });
  function flash(el) { el.scrollIntoView({ behavior: smooth(), block: 'center' }); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
  const smooth = () => (W.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

  // 划线：在卡片原文中选中文字自动带入
  document.addEventListener('selectionchange', () => {
    const sel = W.getSelection(); if (!sel || sel.isCollapsed) return;
    const node = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
    const textEl = node && node.closest('.card .text'); if (!textEl) return;
    const cardEl = textEl.closest('.card'); const q = sel.toString().replace(/\s+/g, ' ').trim().slice(0, 120);
    if (q.length < 2) return;
    st.sel[cardEl.dataset.id] = q; refreshQuote(cardEl, q);
  });
  function refreshQuote(cardEl, q) {
    const box = $('.vquote', cardEl); if (!box) return;
    box.classList.toggle('has', !!q);
    box.innerHTML = `<span class="mono">QUOTE</span><span class="qt">${q ? '“' + esc(q) + '”' : '在上方原文中选中文字，自动带入划线'}</span>${q ? '<button class="qx" aria-label="清除划线">×</button>' : ''}`;
  }

  // ---------- 投票 ----------
  async function submitVote(it, cardEl) {
    const msg = $('.vmsg', cardEl);
    if (!W.Votes) { msg.textContent = '投票模块未加载'; return; }
    const r = $(`input[name="v-${CSS.escape(it.id)}"]:checked`, cardEl);
    if (!r) { msg.textContent = '请先选择一个理由'; msg.classList.add('warn'); return; }
    if (!W.Votes.privacyAccepted()) { const ok = await askPrivacy(); if (!ok) return; W.Votes.acceptPrivacy(); }
    const quote = st.sel[it.id] || '';
    const res = await W.Votes.submit({ url: it.url, reason: r.value, quotes: quote ? [quote] : [], comment: $('.vcomment', cardEl).value }, { sync: !MOCK });
    score(it); updateCard(it);
    const el = $(`.card[data-id="${CSS.escape(it.id)}"] .vmsg`);
    if (el) el.textContent = res.synced ? '已保存，并同步到服务器' : '已保存在本机（服务器同步稍后）';
    if (st.sort === 'human') render();
  }
  function askPrivacy() {
    const d = $('#privacy');
    return new Promise((resolve) => {
      const done = (v) => { d.close(); $('#pvOk').onclick = $('#pvCancel').onclick = null; resolve(v); };
      $('#pvOk').onclick = () => done(true);
      $('#pvCancel').onclick = () => done(false);
      d.oncancel = () => done(false);
      if (has(d, 'showModal')) d.showModal(); else resolve(W.confirm('评价保存在本机，并尽力匿名同步到服务器。同意并提交？'));
    });
  }

  // ---------- 证据抽屉 ----------
  function openDrawer(it) {
    const rec = st.ev[it.id]; if (!rec || !rec.evidence) return;
    const ev = rec.evidence, ex = st.extras[it.id] || {};
    $('#drawerNo').textContent = `ACCESS FILE · X-${pad(it.rank + 1)} · ${rec.mode === 'semantic' ? 'SEMANTIC' : 'LEXICAL'}`;
    $('#drawerTitle').textContent = it.title;
    const date = (t) => (t ? new Date(t * (t < 1e12 ? 1000 : 1)).toISOString().slice(0, 10) : '');
    const mark = (w, matched) => {
      let h = esc(String(w || '').slice(0, CFG.windowMax));
      (matched || []).map((m) => (typeof m === 'string' ? m : m.v)).filter((v) => v && v.length >= 1).sort((a, b) => b.length - a.length)
        .forEach((v) => { const ev2 = esc(v); h = h.split(ev2).join(`<b>${ev2}</b>`); });
      return h;
    };
    const src = (s) => {
      const zh = /zhihu\.com$/.test(s.host || '') || s.engine === 'pool' || s.engine === 'zhihu';
      return `<li class="src">
        <div class="src-h"><span class="eng e-${esc(s.engine)}">${ENGINE[s.engine] || '全网'}</span><span class="host mono">${esc(s.host || '')}</span><span>${esc(s.author || '')}</span><span class="mono dim">${date(s.editTime)}</span></div>
        <div class="win">${mark(s.window || s.snippet, s.matched)}</div>
        <div class="src-f mono"><span>SUP ${(+s.support || 0).toFixed(2)}</span>${typeof s.sem === 'number' ? `<span>SEM ${s.sem.toFixed(2)}</span>` : ''}<span>Q ${(+s.quality || 0).toFixed(2)}</span><span>CLUSTER ${esc(s.clusterId)}</span><a class="${zh ? 'zh' : ''}" href="${esc(s.url)}" target="_blank" rel="noopener">${zh ? '去知乎读原文' : '打开来源'} ↗</a></div>
      </li>`;
    };
    const claims = ev.claims.map((c, i) => {
      const cl = it.claims.find((x) => x.id === c.claimId) || {};
      const groups = new Map();
      (c.sources || []).forEach((s) => { const k = String(s.clusterId); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); });
      const srcHtml = [...groups.values()].map((g) => g.length > 1 ? `<li class="cluster"><div class="cl-h mono">CLUSTER · 同源 ${g.length} 篇合并为 1 个来源</div><ul>${g.map(src).join('')}</ul></li>` : src(g[0])).join('');
      return `<section class="ev">
        <div class="ev-h mono"><span>EVIDENCE · EV-${pad(i + 1)} · ${cl.type === 'fact' ? 'FACT' : 'EXPERIENCE'}${cl.checkability != null ? ' · CHECK ' + (+cl.checkability).toFixed(2) : ''}</span><span class="s-${esc(c.status)}">${STATUS[c.status] || c.status} · S ${(+c.S || 0).toFixed(2)}</span></div>
        <blockquote>${esc(cl.text || '')}</blockquote>
        ${c.range ? `<div class="range"><span class="mono">RANGE</span>${esc(c.range.text || c.range.label || '')}</div>` : ''}
        ${srcHtml ? `<div class="link mono">CLAIM ⇄ SOURCES · ${groups.size} 个独立来源</div><ul class="srcs">${srcHtml}</ul>` : '<p class="dim small">没有找到独立来源讲过这件事。未印证 ≠ 假。</p>'}
      </section>`;
    }).join('');
    const excl = (ev.excluded || []).map((e) => `<li><span class="why-x mono">${esc(EXCLUDE[e.reason] || e.reason)}</span><span class="t">${esc(e.title || e.url)}</span><span class="dim">${esc(e.author || e.host || '')}${e.note ? ' · ' + esc(e.note) : ''}</span></li>`).join('');
    const papers = (ex.papers || ev.papers || []).map((p) => `<li><span class="eng e-openalex">论文</span>${esc(p.title)} <span class="dim mono">${esc(p.year || '')}</span>${p.doi ? ` <a href="https://doi.org/${esc(String(p.doi).replace(/^https?:\/\/doi\.org\//, ''))}" target="_blank" rel="noopener">DOI ↗</a>` : ''}</li>`).join('');
    const fs = ex.firstSeen || ev.firstSeen;
    $('#drawerBody').innerHTML = `
      <div class="ev-sum"><div><b>${ev.independentCount || 0}</b><span>独立来源</span></div><div><b>${(+ev.corr || 0).toFixed(2)}</b><span>印证系数</span></div><div><b>${(+ev.contra || 0).toFixed(2)}</b><span>冲突系数</span></div><div><b>${(ev.excluded || []).length}</b><span>已排除</span></div></div>
      ${claims || '<p class="dim">没有抽到可核对的断言。</p>'}
      ${excl ? `<section class="excl"><div class="ev-h mono"><span>EXCLUDED · 已排除</span><span>不计入独立来源</span></div><ul>${excl}</ul></section>` : ''}
      ${papers || fs ? `<section class="extras"><div class="ev-h mono"><span>PAPERS &amp; SNAPSHOTS</span><span>仅供参考，不加分</span></div><ul>${papers}${fs ? `<li><span class="eng e-wayback">快照</span>最早快照 ${esc(fs.ts || '')} <a href="${esc(fs.url)}" target="_blank" rel="noopener">↗</a></li>` : ''}</ul></section>` : ''}
      <p class="fine mono">命中窗口 ≤120 字 · 基于开放平台摘录 · 未印证 ≠ 假 · 不证明作者身份</p>`;
    const d = $('#drawer'); d.classList.add('open'); d.setAttribute('aria-hidden', 'false'); $('#scrim').hidden = false;
    $('#drawerClose').focus({ preventScroll: true });
  }
  function closeDrawer() { const d = $('#drawer'); d.classList.remove('open'); d.setAttribute('aria-hidden', 'true'); $('#scrim').hidden = true; }
  $('#drawerClose').addEventListener('click', closeDrawer);
  $('#scrim').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });

  // ---------- “看山闻到”推荐卡 ----------
  function renderPick() {
    const best = sorted('algo').find((x) => st.ev[x.id] && st.ev[x.id].evidence && st.ev[x.id].evidence.independentCount > 0);
    const box = $('#pick');
    if (!best) { box.hidden = true; KS.set('land', '核对完了。这次没找到被独立来源印证的说法——<b>未印证 ≠ 假</b>，可以看看亲历信号最强的几条。'); return; }
    const ev = st.ev[best.id].evidence, n = ev.independentCount;
    const c = ev.claims.find((x) => x.status === 'corroborated') || ev.claims[0];
    const cl = best.claims.find((x) => x.id === (c && c.claimId)) || {};
    const hosts = [...new Set(ev.claims.flatMap((x) => (x.sources || []).map((s) => s.author || s.host)))].slice(0, 4);
    box.hidden = false;
    box.innerHTML = `<div class="pick-k"><strong>看山闻到</strong><span class="mono">PICK / X-${pad(best.rank + 1)}</span></div>
      <div class="pick-b">
        <div class="pick-score"><b>${Math.round(best.s.total)}</b><span class="mono">/ 100</span></div>
        <div class="pick-m">
          <h3>${esc(best.title)}</h3>
          <p><b>${n}</b> 个独立来源提供印证${hosts.length ? `<span class="pick-hosts">${hosts.map(esc).join('、')}</span>` : ''}</p>
          ${cl.text ? `<blockquote>${esc(cl.text)}</blockquote>` : ''}
          <div class="actions"><button class="primary" id="pickGo">看这条回答</button><button class="ghost" id="pickEv">证据档案</button></div>
        </div>
      </div>`;
    $('#pickGo').onclick = () => { const el = $(`.card[data-id="${CSS.escape(best.id)}"]`); if (el) flash(el); };
    $('#pickEv').onclick = () => openDrawer(best);
    KS.set('land', `闻到了！<b>${esc(best.author)}</b> 的回答中，有细节得到 <b>${n}</b> 个独立来源印证。`);
    KS.flyTo(box);
  }

  // ---------- 原理页（常量直接读 Score.CONST） ----------
  function renderAbout() {
    const C = (W.Score && W.Score.CONST) || null;
    const CC = (W.Corroborate && W.Corroborate.CONST) || {};
    const v = (x, d) => (x == null ? d : x);
    const k = C || { wCorr: 15, wContra: 12, wCopy: 10, llmMax: 5, modelPtsMax: 20, rankTotal: 0.7, rankRel: 30, noisyOr: 0.6, semMid: 0.62, semSpan: 0.3, supportThreshold: 0.6, badge: { knowledgeT: 75, knowledgeN: 2, knowledgeContra: 0.3, doubtContra: 0.5 }, human: { minVoters: 3, wSolid: 2, wLogic: 1, wAgree: 1, wFake: -2, wFallacy: -1, wOppose: -1 } };
    const b = k.badge || {}, h = k.human || {};
    const CRIT = [
      ['具体', 'SPECIFIC', '人、时、地、事、果：讲得出自己做过什么、什么时候、在哪里、结果如何。'],
      ['可核对', 'CHECKABLE', '口岸、医院、年份、价格、时长——别人可以去核实的锚点。'],
      ['被印证', 'CORROBORATED', '别的独立作者在别处讲过同样的事；同作者、转载、通稿只算一个来源。'],
      ['不冲突', 'CONSISTENT', '与可靠来源对得上；只有数字或年份明显冲突时才标“存疑”。'],
      ['非搬运', 'ORIGINAL', '不是抄来洗过的：5 字 shingle Jaccard 与最长公共子串识别转载。'],
    ];
    const REFS = [
      ['FActScore', 'Min et al., 2023', '把长文拆成原子断言逐条核对'],
      ['SAFE', 'Wei et al., 2024', '断言 → 检索 → 核对的自动事实性评估'],
      ['FEVER', 'Thorne et al., 2018', '断言 + 证据句的事实核查数据集'],
      ['GLTR', 'Gehrmann et al., 2019', 'AI 文本统计检测——以及它为何可被改写绕过'],
      ['Shingling', 'Broder, 1997', '文档相似与转载识别'],
      ['Noisy-OR', 'Pearl, 1988', '多个独立来源的证据聚合'],
      ['Community Notes', 'Wojcik et al., 2022', '桥接算法：跨阵营都认可才算数'],
      ['A Plan for Spam', 'Paul Graham, 2002', '可解释的规则 + 统计过滤营销'],
      ['Jev / System-One', 'TypeSafe, 2026', '只做类型化判断、不生成文本的决策模型'],
    ];
    $('#aboutBody').innerHTML = `
      <div class="label mono">METHOD FILE · M-001</div>
      <h2>一个回答的真实度，是怎么算出来的？</h2>
      <p class="lead">从回答里提取具体的亲历细节，再去独立来源核对。你可以沿着每一项分数，查到对应的原文与证据。</p>
      <h3><span class="mono">01</span> 五条标准</h3>
      <div class="crit">${CRIT.map((c, i) => `<div><span class="mono">C-${pad(i + 1, 2)} · ${c[1]}</span><b>${c[0]}</b><p>${c[2]}</p></div>`).join('')}</div>
      <h3><span class="mono">02</span> 公式与常量 ${C ? '<span class="tag mono sem">LIVE · shared/score.js</span>' : '<span class="tag mono">FALLBACK</span>'}</h3>
      <pre class="formula mono">u_k  = max_{s∈簇k} sup(c,s)·q(s)
S_c  = 1 − Π_k (1 − ${v(k.noisyOr, 0.6)}·u_k)                 <i>// Noisy-OR：1 个强源≈${v(k.noisyOr, 0.6)}</i>
Corr = 0.7·max_c S_c + 0.3·mean_c S_c
sup  = max(support, 0.5·support + 0.5·semN)      <i>// 仅当字面 support ≥ 0.35 时语义才可补强</i>
semN = clamp((cos − ${k.semMid}) / ${k.semSpan}, 0, 1)
T    = clamp(E + ${k.wCorr}·Corr − ${k.wContra}·Contra − ${k.wCopy}·Copy + L, 0, 100)   <i>// L ∈ [−${k.llmMax}, +${k.llmMax}]</i>
R    = ${k.rankTotal}·T + ${k.rankRel}·rel                             <i>// rel：与问题相关度，防跑题</i>
H    = ${h.wSolid}·证据扎实 + ${h.wLogic}·逻辑缜密 + ${h.wAgree}·认同 − ${-h.wFake}·证据不实 − ${-h.wFallacy}·逻辑谬误 − ${-h.wOppose}·反对   <i>// <${h.minVoters} 人：待更多评价</i></pre>
      <table class="consts"><thead><tr><th>常量</th><th>值</th><th>含义</th></tr></thead><tbody>
        <tr><td class="mono">supportThreshold</td><td class="mono">${v(CC.supportThreshold, k.supportThreshold)}</td><td>sup 达到该值才算“支持”</td></tr>
        <tr><td class="mono">authorityQ</td><td class="mono">${CC.authorityQ ? Object.entries(CC.authorityQ).map(([a, q]) => `${a}→${q}`).join(' ') : '1→0.3 2→0.6 3→0.85 4→1.0'}</td><td>全网来源按权威等级的质量 q；知乎 q = 0.4 + 0.6·E/100</td></tr>
        <tr><td class="mono">marketingDamp</td><td class="mono">${v(CC.marketingDamp, 0.5)}</td><td>营销/模板重的来源质量 ×</td></tr>
        <tr><td class="mono">badge.knowledge</td><td class="mono">T≥${b.knowledgeT} · N≥${b.knowledgeN} · Contra&lt;${b.knowledgeContra}</td><td>“真知识”徽章（且无搬运、证据不实 ≤ 证据扎实）</td></tr>
        <tr><td class="mono">badge.doubt</td><td class="mono">Contra≥${b.doubtContra}</td><td>“存疑”徽章，并排展示双方原文</td></tr>
        <tr><td class="mono">modelPtsMax</td><td class="mono">${k.modelPtsMax}</td><td>模型对总分的影响上限（分）</td></tr>
      </tbody></table>
      <h3><span class="mono">03</span> 模型做什么，不做什么</h3>
      <div class="roles">
        <div><span class="mono">ON-DEVICE · bge-small-zh</span><b>端侧语义印证</b><p>只判断“断言与来源窗口是不是在说同一件事”，只影响印证子项；在你的浏览器里运行，回答文本不外发。加载失败自动回退字面模式。</p></div>
        <div><span class="mono">SYSTEM-ONE · LATER</span><b>类型化决策</b><p>只回答固定选项的小问题（亲历/转述/常识/广告），不生成文本，影响 ≤ ±${k.llmMax} 分。后续可替换为 Jev API 或端侧开源复刻。</p></div>
        <div><span class="mono">CAP · ${k.modelPtsMax}/100</span><b>模型贡献上限</b><p>总分由公开公式算出；模型合计影响 ≤ ${k.modelPtsMax} 分，每张卡片都标注“模型贡献 x/20”。</p></div>
      </div>
      <h3><span class="mono">04</span> 先例与论文</h3>
      <ol class="refs">${REFS.map((r) => `<li><b>${r[0]}</b><span class="mono">${r[1]}</span><span>${r[2]}</span></li>`).join('')}</ol>
      <h3><span class="mono">05</span> 边界声明</h3>
      <ul class="limits"><li><b>未印证 ≠ 假。</b>只有冲突才标“存疑”。</li><li>印证的是这类经历和可核对的细节，<b>不证明作者本人身份</b>。</li><li>只基于知乎开放平台返回的摘录（约 1000 字），命中窗口 ≤120 字并链接原文。</li><li>真人分与算法分分开展示、分开排序。</li></ul>
      <h3><span class="mono">06</span> 亲历信号表</h3>
      <div class="sig-table">${W.Signals ? `<table><tbody>${W.Signals.SIGNALS.map((s) => `<tr class="${s.kind === '+' ? 'pos' : 'neg'}"><td>${esc(s.label)}</td><td class="mono">${s.kind}${s.w}</td><td class="dim">${esc(s.tip || '营销、导流类表述')}</td></tr>`).join('')}</tbody></table>` : ''}</div>`;
  }

  // ---------- 人味自检（沿用 v1） ----------
  const draft = $('#draft');
  const BAD = '首先，考研二战是否值得，因人而异，需要具体情况具体分析。其次，很多人认为二战压力很大，但一般来说，只要方法得当就能成功。此外，值得注意的是，随着考研人数的不断增加，竞争也越来越激烈。综上所述，建议大家结合自身情况做出选择。希望以上内容对你有帮助！';
  const GOOD = '我是 2022 年二战上岸的。一战考了 338，差国家线 7 分，当时在学校门口租了个 800 块一个月的单间。一开始觉得只是运气差，后来复盘才发现，专业课真题我只刷了一遍。二战那年我每天 7 点到图书馆，硬着头皮把 10 年真题刷了三遍。最后考了 381，现在在南京读研二。说实话不后悔，但那一年的孤独感真的很难熬。';
  $('#tryBad').addEventListener('click', () => { draft.value = BAD; selfCheck(); });
  $('#tryGood').addEventListener('click', () => { draft.value = GOOD; selfCheck(); });
  draft.addEventListener('input', selfCheck);
  function selfCheck() {
    const t = draft.value.trim(), out = $('#selfOut');
    if (!t || !W.Signals) { out.innerHTML = '<div class="empty"><b>亲历雷达</b><span>输入草稿后，在这里查看逐句标注。</span></div>'; return; }
    const { analyze, highlight, SIGNALS } = W.Signals;
    const a = analyze(t);
    const pos = SIGNALS.filter((s) => s.kind === '+');
    const radar = radarSvg(pos.map((s) => { const p = a.parts.find((x) => x.id === s.id); return { label: s.label, v: p ? Math.min(1, 0.35 + 0.65 * (p.count - 1) / Math.max(1, s.cap - 1)) : 0 }; }));
    const negs = a.parts.filter((p) => p.kind === '-' && p.count);
    const tipOf = (id) => (SIGNALS.find((s) => s.id === id) || {}).tip;
    out.innerHTML = `
      <div class="self-head"><div class="ring sm"><svg viewBox="0 0 64 64"><circle class="track" r="26" cx="32" cy="32"/><circle class="seg-exp" r="26" cx="32" cy="32" stroke-dasharray="${a.score / 100 * 163.4} 999"/></svg><b>${a.score}</b><span class="mono">HUMAN</span></div>
      <div><div class="label mono">RESULT · ${a.score >= CFG.expMin ? 'FIRST-HAND' : 'GENERIC'}</div><b>人味（亲历度）${a.score}</b><br/><span class="dim">${a.score >= CFG.expMin ? '读者能感受到你真的经历过。' : '更像经验总结。补一些只有你知道的细节吧。'}</span></div></div>
      ${radar}
      ${a.missing.length ? `<h4 class="mono">ADD · 可以补充</h4><ul class="tips">${a.missing.map((s) => `<li>${esc(s.tip)}</li>`).join('')}</ul>` : ''}
      ${negs.length ? `<h4 class="mono">CUT · 可以删改</h4><ul class="tips neg">${negs.map((p) => `<li>${esc(p.label)}：${(p.examples || []).map((x) => `“${esc(x)}”`).join(' ')}${tipOf(p.id) ? `<br/><span class="dim">${esc(tipOf(p.id))}</span>` : ''}</li>`).join('')}</ul>` : ''}
      <h4 class="mono">ANNOTATED · 逐句标注</h4><div class="text">${highlight(t, a.spans)}</div>`;
  }
  function radarSvg(axes) {
    const N = axes.length, R = 78, cx = 130, cy = 108;
    const pt = (i, r) => { const g = -Math.PI / 2 + (i * 2 * Math.PI) / N; return [cx + r * Math.cos(g), cy + r * Math.sin(g)]; };
    const grid = [0.33, 0.66, 1].map((kk) => `<polygon points="${axes.map((_, i) => pt(i, R * kk).join(',')).join(' ')}" class="g"/>`).join('');
    const spokes = axes.map((_, i) => `<line x1="${cx}" y1="${cy}" x2="${pt(i, R)[0]}" y2="${pt(i, R)[1]}" class="g"/>`).join('');
    const shape = `<polygon points="${axes.map((x, i) => pt(i, R * Math.max(0.04, x.v)).join(',')).join(' ')}" class="s"/>`;
    const labels = axes.map((x, i) => { const [lx, ly] = pt(i, R + 17); return `<text x="${lx}" y="${ly}" text-anchor="middle" dominant-baseline="middle">${esc(x.label.replace('具体', ''))}</text>`; }).join('');
    return `<svg class="radar" viewBox="0 0 260 216" role="img" aria-label="人味雷达图">${grid}${spokes}${shape}${labels}</svg>`;
  }

  // ---------- 启动 ----------
  for (const img of document.images) {
    let retries = 0;
    function retry() {
      if (retries >= 8) return;
      const src = img.src;
      setTimeout(() => {
        if (img.src !== src || img.naturalWidth) return;
        const next = new URL(src);
        next.searchParams.set('r', ++retries);
        img.src = next.href;
      }, Math.min(6000, 400 * 2 ** retries + Math.random() * 250));
    }
    img.addEventListener('error', retry);
    if (img.complete && !img.naturalWidth && img.src) retry();
  }
  if (W.Votes) W.Votes.cid();
  sys(MOCK ? 'SYSTEM · MOCK' : 'SYSTEM · READY');
  const q0 = PARAMS.get('q');
  const tab0 = PARAMS.get('tab');
  if (tab0) showTab(tab0);
  if (q0) { $('#q').value = q0; run(q0); }
  modelBar();
  // The dynamic bundle can execute on either side of window.load.
  function backgroundModel() {
    const start = () => { if (autoModel && W.Embed?.state === 'idle') W.Embed.load(); };
    if (W.requestIdleCallback) W.requestIdleCallback(start, { timeout: 1500 });
    else setTimeout(start, 0);
  }
  if (document.readyState === 'complete') backgroundModel();
  else W.addEventListener('load', backgroundModel, { once: true });
})();
