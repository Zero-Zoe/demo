// 总分与排序（纯函数，UMD → window.Score）。所有常量集中在 CONST，原理页直接展示。
(function (root) {
  const CONST = {
    wCorr: 15,          // Corr 加分系数
    wContra: 12,        // Contra 扣分系数
    wCopy: 10,          // 抄袭/转载扣分
    llmMax: 5,          // L ∈ [−5, +5]
    modelPtsMax: 20,    // |modelPts| 上限
    rankTotal: 0.7,     // R = 0.7·T + 30·rel
    rankRel: 30,
    badge: { knowledgeT: 75, knowledgeN: 2, knowledgeContra: 0.3, doubtContra: 0.5 },
    human: { minVoters: 3, wSolid: 2, wLogic: 1, wAgree: 1, wFake: -2, wFallacy: -1, wOppose: -1 },
    noisyOr: 0.6,       // 一个强来源≈0.6
    semMid: 0.62, semSpan: 0.30, supportThreshold: 0.6,
  };

  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const r2 = (x) => Math.round(x * 100) / 100;
  const num = (x) => (Number.isFinite(+x) ? +x : 0);

  // 真人分：H = 2·证据扎实 + 逻辑缜密 + 认同 − 2·证据不实 − 逻辑谬误 − 反对；人数<3 → pending
  function humanScore(agg) {
    const a = agg || {};
    const h = CONST.human;
    const solid = num(a.solid), logic = num(a.logic), agree = num(a.agree), fake = num(a.fake), fallacy = num(a.fallacy), oppose = num(a.oppose);
    const n = a.n != null ? num(a.n) : a.voters != null ? num(a.voters) : solid + logic + agree + fake + fallacy + oppose;
    if (n < h.minVoters) return { status: 'pending', label: '待更多评价', n, score: null };
    const score = h.wSolid * solid + h.wLogic * logic + h.wAgree * agree + h.wFake * fake + h.wFallacy * fallacy + h.wOppose * oppose;
    return { status: 'ok', n, score };
  }

  const rankKey = (total, rel) => CONST.rankTotal * num(total) + CONST.rankRel * num(rel);

  function topReasons(parts) {
    const ps = (parts || []).filter((p) => p && p.contrib).slice().sort((a, b) => Math.abs(b.contrib) - Math.abs(a.contrib)).slice(0, 3);
    return ps.map((p) => `${p.label}${p.contrib > 0 ? '+' : ''}${p.contrib}`).join('；');
  }

  function finalScore(o) {
    o = o || {};
    const E = clamp(num(o.E), 0, 100), corr = clamp(num(o.corr), 0, 1), corrLex = clamp(num(o.corrLexical != null ? o.corrLexical : o.corr), 0, 1);
    const contra = clamp(num(o.contra), 0, 1), copy = num(o.copy) === 1 ? 1 : 0;
    const L = clamp(num(o.llm && typeof o.llm === 'object' ? o.llm.L : o.llm), -CONST.llmMax, CONST.llmMax);
    const n = num(o.n);
    const parts = [
      { id: 'E', label: '亲历信号', pts: r2(E), max: 100, reason: topReasons(o.parts) || '规则信号', evidence: [] },
      { id: 'corr', label: '独立印证', pts: r2(CONST.wCorr * corr), max: CONST.wCorr, reason: `Corr=${r2(corr)}${n ? `，${n} 个独立来源` : ''}`, evidence: [] },
      { id: 'contra', label: '冲突扣分', pts: r2(-CONST.wContra * contra), max: 0, reason: `Contra=${r2(contra)}`, evidence: [] },
      { id: 'copy', label: '抄袭/转载', pts: r2(-CONST.wCopy * copy), max: 0, reason: copy ? '与他人内容高度重合' : '未发现', evidence: [] },
      { id: 'llm', label: '类型化判断 L', pts: r2(L), max: CONST.llmMax, reason: L ? `System-One 校正 ${L}` : '未启用/中性', evidence: [] },
    ];
    // 所有展示项精确到 0.01 分，先以整数相加，再计算截断项。
    const cents = parts.reduce((sum, p) => sum + Math.round(p.pts * 100), 0);
    const totalCents = clamp(cents, 0, 10000);
    const total = totalCents / 100;
    if (totalCents !== cents) parts.push({ id: 'clamp', label: '截断到 0–100', pts: (totalCents - cents) / 100, max: 0, reason: '总分限定在 0–100', evidence: [] });
    const modelPts = r2(clamp(CONST.wCorr * (corr - corrLex) + L, -CONST.modelPtsMax, CONST.modelPtsMax));

    const b = CONST.badge, badges = [];
    if (n >= 1) badges.push({ id: 'corroborated', label: `被 ${n} 个独立来源印证` });
    const hs = o.human || {};
    const humanOk = num(hs.fake) <= num(hs.solid);
    if (total >= b.knowledgeT && n >= b.knowledgeN && contra < b.knowledgeContra && !copy && humanOk) badges.push({ id: 'knowledge', label: '真知识' });
    if (contra >= b.doubtContra) badges.push({ id: 'doubt', label: '存疑' });
    return { total, parts, modelPts, badges };
  }

  const api = { CONST, finalScore, rankKey, humanScore, clamp };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Score = api;
})(typeof window !== 'undefined' ? window : globalThis);
