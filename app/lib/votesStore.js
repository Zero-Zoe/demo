// 理由票存储：JSON 文件尽力持久化，写失败退化为内存。按 cid 每分钟 20 次限流。
const fs = require('node:fs');
const path = require('node:path');

const STANCES = ['agree', 'disagree'];
const REASONS = ['认同观点', '逻辑缜密', '证据扎实', '反对观点', '逻辑谬误', '证据不实'];
const LIMIT = { perMin: 20, maxQuotes: 5, maxComment: 200 };

function createVotesStore({ file = path.join(__dirname, '..', 'data', 'votes.json'), now = Date.now } = {}) {
  let db = {}; // url -> { cid -> vote }
  try { db = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { db = {}; }
  const hits = new Map(); // cid -> timestamps
  let persistOk = true;

  function persist() {
    if (!persistOk) return;
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(db)); } catch { persistOk = false; }
  }
  function limited(cid) {
    const t = now();
    const arr = (hits.get(cid) || []).filter((x) => t - x < 60000);
    arr.push(t); hits.set(cid, arr);
    return arr.length > LIMIT.perMin;
  }
  function agg(url) {
    const votes = Object.values(db[url] || {});
    const reasons = Object.fromEntries(REASONS.map((r) => [r, 0]));
    let agree = 0, disagree = 0;
    for (const v of votes) { v.stance === 'agree' ? agree++ : disagree++; if (v.reason in reasons) reasons[v.reason]++; }
    return { url, n: votes.length, agree, disagree, reasons };
  }
  function add({ url, stance, reason, quotes, comment, cid } = {}) {
    if (!url || typeof url !== 'string' || !STANCES.includes(stance) || !cid || typeof cid !== 'string') return { ok: false, status: 400, error: '参数不合法' };
    if (limited(cid)) return { ok: false, status: 429, error: '操作太频繁，请稍后再试' };
    url = url.slice(0, 300);
    (db[url] = db[url] || {})[cid.slice(0, 64)] = {
      stance, reason: REASONS.includes(reason) ? reason : '',
      quotes: (Array.isArray(quotes) ? quotes : []).slice(0, LIMIT.maxQuotes).map((q) => String(q).slice(0, 200)),
      comment: String(comment || '').slice(0, LIMIT.maxComment), t: now(),
    };
    persist();
    return { ok: true, agg: agg(url) };
  }
  const aggs = (urls) => Object.fromEntries(urls.filter(Boolean).slice(0, 50).map((u) => [u, agg(u)]));
  return { add, agg, aggs, persisted: () => persistOk };
}

module.exports = { createVotesStore, REASONS, LIMIT };
