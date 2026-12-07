// 有理由赞同 / 反对：本地优先（localStorage），尽力同步 POST /api/votes。UMD → window.Votes
(function (root) {
  const KEY = 'kanshan.votes.v2';
  const CID_KEY = 'kanshan.cid';
  const PRIVACY_KEY = 'kanshan.privacy.ok';
  // id 与 Score.humanScore(agg) 的字段一致：solid/logic/agree/fake/fallacy/oppose
  const REASONS = [
    { id: 'agree', stance: 'up', label: '认同观点' },
    { id: 'logic', stance: 'up', label: '逻辑缜密' },
    { id: 'solid', stance: 'up', label: '证据扎实' },
    { id: 'oppose', stance: 'down', label: '反对观点' },
    { id: 'fallacy', stance: 'down', label: '逻辑谬误' },
    { id: 'fake', stance: 'down', label: '证据不实' },
  ];
  const LIMITS = { quote: 120, comment: 140 };

  const store = {
    get(k, d) { try { const v = root.localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { root.localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 隐私模式等：忽略 */ } },
  };

  function cid() {
    let c = store.get(CID_KEY, '');
    if (!c) { c = 'u' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); store.set(CID_KEY, c); }
    return c;
  }
  const all = () => store.get(KEY, {});
  const mine = (url) => all()[url] || null;
  const remote = {}; // url -> 服务端聚合（已含本人）

  function emptyAgg() { const a = { n: 0 }; REASONS.forEach((r) => { a[r.id] = 0; }); return a; }
  function localAgg(url) {
    const a = emptyAgg(); const v = mine(url);
    if (v) { a.n = 1; if (a[v.reason] != null) a[v.reason] = 1; }
    return a;
  }
  // 聚合：服务端数据优先（已包含本人投票），否则只计本机
  function agg(url) {
    const r = remote[url];
    if (r && Number.isFinite(+r.n)) {
      const a = emptyAgg(); a.n = +r.n; REASONS.forEach((x) => { a[x.id] = +r[x.id] || 0; });
      return a;
    }
    return localAgg(url);
  }

  function sanitize(v) {
    const reason = REASONS.find((r) => r.id === v.reason);
    if (!reason) throw new Error('请选择一个理由');
    return {
      url: String(v.url || ''), stance: reason.stance, reason: reason.id,
      quotes: (v.quotes || []).map((q) => String(q).trim().slice(0, LIMITS.quote)).filter(Boolean).slice(0, 3),
      comment: String(v.comment || '').trim().slice(0, LIMITS.comment), ts: Date.now(),
    };
  }

  async function submit(v, { sync = true } = {}) {
    const vote = sanitize(v);
    const db = all(); db[vote.url] = vote; store.set(KEY, db);
    if (!sync || typeof fetch !== 'function') return { ok: true, local: true, agg: agg(vote.url) };
    try {
      const r = await fetch('./api/votes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...vote, cid: cid() }) });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d && d.agg) remote[vote.url] = d.agg;
      return { ok: true, synced: r.ok, agg: agg(vote.url) };
    } catch (e) {
      return { ok: true, synced: false, agg: agg(vote.url) };
    }
  }

  async function pull(urls) {
    if (!urls || !urls.length || typeof fetch !== 'function') return;
    try {
      const r = await fetch('./api/votes?urls=' + encodeURIComponent(urls.join(',')));
      if (!r.ok) return;
      const d = await r.json();
      const m = (d && (d.agg || d.votes || d)) || {};
      Object.keys(m).forEach((u) => { if (m[u] && typeof m[u] === 'object') remote[u] = m[u]; });
    } catch (e) { /* 尽力而为 */ }
  }

  // 真人分：优先 window.Score.humanScore（同一公式），否则本地兜底
  function human(url) {
    const a = agg(url);
    if (root.Score && typeof root.Score.humanScore === 'function') return { ...root.Score.humanScore(a), agg: a };
    const score = 2 * a.solid + a.logic + a.agree - 2 * a.fake - a.fallacy - a.oppose;
    return a.n < 3 ? { status: 'pending', label: '待更多评价', n: a.n, score: null, agg: a } : { status: 'ok', n: a.n, score, agg: a };
  }

  const privacyAccepted = () => !!store.get(PRIVACY_KEY, false);
  const acceptPrivacy = () => store.set(PRIVACY_KEY, true);

  const api = { REASONS, LIMITS, cid, mine, agg, submit, pull, human, privacyAccepted, acceptPrivacy };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Votes = api;
})(typeof window !== 'undefined' ? window : globalThis);
