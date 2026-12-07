// 印证：支持度 / 来源质量 / 冲突 / 经验区间 / Noisy-OR 聚合（纯函数，UMD → window.Corroborate）
(function (root) {
  const CONST = {
    anchorW: { org: 1.0, place: 0.3, time: 0.7, num: 0.8, event: 0.5 },
    topicDamp: 0.3,          // 主题词锚点降权
    supportThreshold: 0.6,     // sup ≥ 0.6 才算支持
    semGate: 0.35,           // 字面支持 ≥0.35 才允许端侧语义补强（语义不能凭空制造印证）
    semMid: 0.62, semSpan: 0.30,
    noisyOr: 0.6,
    authorityQ: { 1: 0.3, 2: 0.6, 3: 0.85, 4: 1.0 },
    marketingDamp: 0.5,
    conflictRatio: 0.5,      // 同单位数字差 >50%
    conflictScore: 0.8,
    corroboratedMin: 0.4, conflictMin: 0.3,
  };
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const MARKETING_IDS = new Set(['promo', 'contact', 'ad', 'price']);

  let defaultAnalyze = null;
  try { if (typeof require === 'function') defaultAnalyze = require('../public/signals.js').analyze; } catch (e) { /* 浏览器 */ }
  const getAnalyze = (a) => a || defaultAnalyze || (root.Signals && root.Signals.analyze) || null;

  const textOf = (s) => String((s && (s.text || s.snippet)) || '') || '';
  const splitSentences = (t) => String(t).split(/(?<=[。！？!?；;\n])/).map((x) => x.trim()).filter(Boolean);
  const numStr = (n) => (typeof n === 'string' ? n : n ? `${n.v}${n.unit || ''}` : '');

  // 展开 claim 锚点为 [{kind, v, w, topic, raw}]
  function anchorList(claim, topicWords, question) {
    const tw = new Set([...(claim?.topicWords || []), ...(topicWords || [])]);
    const out = [];
    const a = (claim && claim.anchors) || {};
    for (const kind of Object.keys(CONST.anchorW)) {
      for (const raw of a[kind] || []) {
        const v = kind === 'num' ? numStr(raw) : String(raw);
        if (!v) continue;
        // 泛化计数（“一个”“两次”“三套”）与模糊时间（“后来”“当时”）不是可核对的锚点
        if (kind === 'num' && raw && /^[一二两三四五六七八九十几\d]$/.test(String(raw.v)) && /^(个|次|套|家|名|件|位|天|年)$/.test(String(raw.unit || ''))) continue;
        if (kind === 'org' && /^(口岸|公司|集团|银行|大学|学院|医院|中心|学校)$/.test(v)) continue; // “口岸”“公司”这类裸后缀不是具体机构
        if (kind === 'time' && /^(后来|当时|那时|现在|今年|去年|之前|以前|最近|第一次|毕业)$/.test(v)) continue;
        const topic = tw.has(v) || Boolean(question && question.includes(v));
        out.push({ kind, v, raw, topic, w: CONST.anchorW[kind] * (topic ? CONST.topicDamp : 1) });
      }
    }
    return out;
  }
  // 数字命中：fact 型要求数值相差 ≤20%；experience 型只要出现同单位数字（经验因人而异，汇总为经验区间）
  // 统一解析千分位、区间和单位，避免“45 分”与“45 分钟”混用。
  const quantity = /(\d+(?:,\d{3})*(?:\.\d+)?)(?:\s*[-–—~到至]\s*(\d+(?:,\d{3})*(?:\.\d+)?))?\s*(万元|人民币|平方米|港币|港元|美元|分钟|小时|个月|公斤|平米|公里|kg|km|万|千|百|元|块|[kKwW]|分|年|周|天|次|斤|平|%|倍|岁|篇|家|个|所|位|份|名|人|条|套|间|米|秒|亿)/g;
  function valuesOf(t, unit) {
    const vals = [];
    for (const m of t.matchAll(quantity)) {
      if (m[3] !== unit) continue;
      vals.push(Number(m[1].replace(/,/g, '')));
      if (m[2]) vals.push(Number(m[2].replace(/,/g, '')));
    }
    return vals;
  }
  function hitNum(a, t, type) {
    if (!a.raw || a.raw.v == null || !a.raw.unit) return t.includes(a.v);
    const target = Number(a.raw.v);
    if (!Number.isFinite(target)) return t.includes(a.v);
    return valuesOf(t, a.raw.unit).some((v) => type !== 'fact' || Math.abs(v - target) <= 0.2 * Math.max(v, target));
  }
  const hit = (a, t, type) => (a.kind === 'num' ? hitNum(a, t, type) : t.includes(a.v));

  // 在来源中找最佳锚点窗口（命中句 ±1）
  function support(claim, source, opts) {
    const anchors = anchorList(claim, opts?.topicWords, opts?.question);
    const total = anchors.reduce((s, a) => s + a.w, 0);
    const none = { score: 0, label: 'unrelated', matched: [], window: '' };
    if (!anchors.length || !total) return none;
    const sents = splitSentences(textOf(source));
    let best = null;
    for (let i = 0; i < sents.length; i++) {
      const win = sents.slice(Math.max(0, i - 1), i + 2).join('');
      const m = anchors.filter((a) => hit(a, win, claim.type));
      const w = m.reduce((s, a) => s + a.w, 0);
      const valid = m.some((a) => (a.kind === 'org' || a.kind === 'place') && !a.topic)
        && m.some((a) => a.kind === 'event' || a.kind === 'time' || a.kind === 'num');
      if (!best || (valid && !best.valid) || (valid === best.valid && w > best.w)) best = { m, w, win, valid };
    }
    if (!best || !best.m.length) return none;
    if (!best.valid) return { ...none, matched: best.m.map((a) => ({ kind: a.kind, v: a.v })), window: best.win };
    const score = +Math.min(1, best.w / total).toFixed(3);
    return { score, label: score >= CONST.supportThreshold ? 'support' : 'unrelated', matched: best.m.map((a) => ({ kind: a.kind, v: a.v })), window: best.win };
  }

  // 来源质量：知乎 0.4+0.6·E/100；全网按 AuthorityLevel；营销/模板重 ×0.5
  function quality(source, analyze) {
    const an = getAnalyze(analyze);
    const res = an ? an(textOf(source)) : null;
    const E = source && source.E != null ? source.E : res ? res.score : 50;
    let q;
    if (source && source.engine === 'global') q = CONST.authorityQ[source.authority] != null ? CONST.authorityQ[source.authority] : 0.3;
    else q = 0.4 + 0.6 * clamp(E, 0, 100) / 100;
    if (res) {
      const mk = res.parts.filter((p) => MARKETING_IDS.has(p.id)).reduce((s, p) => s + p.contrib, 0);
      const tp = res.parts.filter((p) => p.id === 'template' || p.id === 'aiish').reduce((s, p) => s + p.contrib, 0);
      if (mk <= -1 || tp <= -3) q *= CONST.marketingDamp;
    }
    return +q.toFixed(3);
  }

  // 冲突（仅 fact）：org 与 event 都在窗口命中，但同单位数字差 >50% 或年份不符
  function conflict(claim, source) {
    const no = { conflict: false, score: 0, detail: '' };
    if (!claim || claim.type !== 'fact') return no;
    const a = claim.anchors || {};
    const sents = splitSentences(textOf(source));
    const orgs = (a.org || []).map(String), events = (a.event || []).map(String);
    if (!orgs.length || !events.length) return no;
    for (let i = 0; i < sents.length; i++) {
      const win = sents.slice(Math.max(0, i - 1), i + 2).join('');
      if (!orgs.some((o) => win.includes(o))) continue;
      if (!events.some((e) => win.includes(e))) continue;
      for (const n of a.num || []) {
        if (!n || typeof n !== 'object' || !n.unit) continue;
        const cv = parseFloat(String(n.v).replace(/,/g, ''));
        if (!Number.isFinite(cv)) continue;
        const vals = valuesOf(win, n.unit);
        if (vals.length && vals.every((v) => Math.abs(v - cv) / Math.max(v, cv) > CONST.conflictRatio))
          return { conflict: true, score: CONST.conflictScore, window: win, detail: `${orgs[0]}：断言 ${cv}${n.unit}，来源 ${vals.join('/')}${n.unit}` };
      }
      const cy = (a.time || []).map((t) => (String(t).match(/(?:19|20)\d{2}/) || [])[0]).filter(Boolean);
      const sy = [...win.matchAll(/(?<!\d)(?:19|20)\d{2}(?=\s*年)/g)].map((m) => m[0]);
      if (cy.length && sy.length && !sy.some((y) => cy.includes(y)))
        return { conflict: true, score: CONST.conflictScore, window: win, detail: `${orgs[0]}：断言 ${cy[0]} 年，来源 ${sy[0]} 年` };
    }
    return no;
  }

  // 经验区间：supports=[{window|text, ...}]；取与断言数字同单位的数值，汇总成区间
  function experienceRange(claim, supports) {
    const a = (claim && claim.anchors) || {};
    const units = [...new Set((a.num || []).map((n) => n && n.unit).filter(Boolean))];
    if (!units.length || !supports || !supports.length) return null;
    const ev = (a.event && a.event[0]) || '';
    for (const unit of units) {
      const vals = [], clusters = new Set();
      for (const [i, s] of supports.entries()) {
        const found = valuesOf(String(s.window || s.text || s.snippet || ''), unit);
        if (!found.length) continue;
        clusters.add(s.clusterId ?? i);
        for (const v of found) vals.push(v);
      }
      if (!vals.length) continue;
      const n = clusters.size;
      const min = Math.min(...vals), max = Math.max(...vals);
      const rng = min === max ? `${min}` : `${min}–${max}`;
      return { n, unit, min, max, text: `${n} 位独立过来人：${ev}${rng}${unit}` };
    }
    return null;
  }

  const noisyOr = (us) => 1 - us.reduce((p, u) => p * (1 - CONST.noisyOr * (Number.isFinite(u) ? clamp(u, 0, 1) : 0)), 1);

  // 汇总一条回答的印证结果
  function corroborate(answer, claims, candidates, opts) {
    opts = opts || {};
    const fi = opts.filterIndependent;
    const fr = fi ? fi(answer, candidates || []) : { kept: (candidates || []).map((c, i) => ({ ...c, clusterId: i })), excluded: [] };
    const kept = fr.kept || [];
    const excluded = (fr.excluded || []).map((e) => ({ url: e.url, title: e.title, reason: e.reason }));
    const topicWords = opts.topicWords || [];
    const sem = opts.sem;
    const qCache = new Map();
    const q = (s) => { if (!qCache.has(s)) qCache.set(s, quality(s, opts.analyze)); return qCache.get(s); };
    const clusters = new Set();

    const out = (claims || []).map((c) => {
      const byCluster = new Map(), lexByCluster = new Map(), conByCluster = new Map();
      const srcs = [], supports = [];
      for (const s of kept) {
        const sp = support(c, s, { topicWords, question: opts.question });
        let sup = sp.score;
        const sv = sem && sem.get ? sem.get(`${s.url}${c.id}`) : undefined;
        if (sp.score >= CONST.semGate && Number.isFinite(sv)) {
          const semN = clamp((sv - CONST.semMid) / CONST.semSpan, 0, 1);
          sup = Math.max(sp.score, 0.5 * sp.score + 0.5 * semN);
        }
        const cf = conflict(c, s);
        const k = s.clusterId != null ? s.clusterId : s.url;
        const qs = q(s);
        if (cf.conflict) {
          conByCluster.set(k, Math.max(conByCluster.get(k) || 0, cf.score * qs));
          srcs.push({ ...s, support: 0, quality: qs, clusterId: k, window: cf.window, matched: sp.matched, conflict: cf.detail });
          continue;
        }
        if (sup >= CONST.supportThreshold) {
          byCluster.set(k, Math.max(byCluster.get(k) || 0, sup * qs));
          if (sp.score >= CONST.supportThreshold) lexByCluster.set(k, Math.max(lexByCluster.get(k) || 0, sp.score * qs));
          clusters.add(k);
          srcs.push({ ...s, support: +sup.toFixed(3), sem: Number.isFinite(sv) ? sv : undefined, quality: qs, clusterId: k, window: sp.window, matched: sp.matched });
          supports.push({ window: sp.window, clusterId: k });
        }
      }
      const S = noisyOr([...byCluster.values()]);
      const Slex = noisyOr([...lexByCluster.values()]);
      const C = noisyOr([...conByCluster.values()]);
      const status = C >= CONST.conflictMin && C > S ? 'conflict' : S >= CONST.corroboratedMin ? 'corroborated' : 'unverified';
      const r = { claimId: c.id, status, S: +S.toFixed(3), Slex: +Slex.toFixed(3), C: +C.toFixed(3), sources: srcs };
      if (c.type === 'experience') { const range = experienceRange(c, supports); if (range) r.range = range; }
      return r;
    });

    const agg = (arr) => (arr.length ? 0.7 * Math.max(...arr) + 0.3 * (arr.reduce((a, b) => a + b, 0) / arr.length) : 0);
    const corr = agg(out.map((x) => x.S));
    const corrLexical = agg(out.map((x) => x.Slex));
    const contra = out.length ? Math.max(...out.map((x) => x.C)) : 0;
    const copy = excluded.some((e) => e.reason === 'reprint') ? 1 : 0;
    return {
      answerId: answer && (answer.id || answer.url),
      claims: out.map(({ Slex, ...r }) => r),
      independentCount: clusters.size,
      excluded,
      corr: +corr.toFixed(3), corrLexical: +corrLexical.toFixed(3), contra: +contra.toFixed(3), copy,
      calls: 0, cached: false,
    };
  }

  const api = { CONST, support, quality, conflict, experienceRange, corroborate, noisyOr };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Corroborate = api;
})(typeof window !== 'undefined' ? window : globalThis);
