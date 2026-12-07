// 理由票按 URL、cid 覆盖更新。单进程内同步原子替换文件，写失败仍保留内存中的投票。
const fs = require('node:fs');
const path = require('node:path');
const { createLimiter } = require('./rateLimit');

const REASONS = ['认同观点', '逻辑缜密', '证据扎实', '反对观点', '逻辑谬误', '证据不实'];
const REASON_IDS = ['agree', 'logic', 'solid', 'oppose', 'fallacy', 'fake'];
const LIMIT = { perMin: 20, maxQuotes: 5, maxComment: 200, maxQuote: 200, maxUrl: 300, maxCid: 64, maxUrls: 50 };
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function validUrl(url) {
  if (typeof url !== 'string' || url.length > LIMIT.maxUrl || !/^https?:\/\//i.test(url) || /[\s\x00-\x1f\x7f]/u.test(url)) return false;
  try { const u = new URL(url); return Boolean(u.hostname && !u.username && !u.password); } catch { return false; }
}

function browserAgg(a) {
  const counts = Object.fromEntries(REASON_IDS.map((id, i) => [id, a.reasons[REASONS[i]]]));
  return { ...a, ...counts };
}

function createVotesStore({ file = path.join(__dirname, '..', 'data', 'votes.json'), now = Date.now } = {}) {
  const db = Object.create(null);
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (record(saved)) for (const [url, entries] of Object.entries(saved)) {
      if (!validUrl(url) || !record(entries)) continue;
      const byCid = Object.create(null);
      for (const [cid, v] of Object.entries(entries)) {
        if (record(v) && ['agree', 'disagree'].includes(v.stance)) byCid[cid] = v;
      }
      db[url] = byCid;
    }
  } catch { /* 初次启动或无法读取文件 */ }
  const limited = createLimiter(LIMIT.perMin, now);
  let persistOk = true;

  function persist() {
    if (!persistOk) return;
    const tmp = file + '.' + process.pid + '.tmp';
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch {
      persistOk = false;
      try { fs.unlinkSync(tmp); } catch { /* 未创建临时文件 */ }
    }
  }
  function agg(url) {
    const votes = Object.values(db[url] || {});
    const reasons = Object.fromEntries(REASONS.map((r) => [r, 0]));
    let agree = 0, disagree = 0;
    for (const v of votes) {
      if (v.stance === 'agree') agree++; else disagree++;
      if (Object.hasOwn(reasons, v.reason)) reasons[v.reason]++;
    }
    return { url, n: votes.length, agree, disagree, reasons };
  }
  function add(input) {
    const invalid = { ok: false, status: 400, error: '参数不合法' };
    if (!record(input)) return invalid;
    const { url, cid, quotes = [], comment = '', reason } = input;
    const browser = input.stance === 'up' || input.stance === 'down';
    const stance = browser ? (input.stance === 'up' ? 'agree' : 'disagree') : input.stance;
    const reasonIdx = REASON_IDS.includes(reason) ? REASON_IDS.indexOf(reason) : REASONS.indexOf(reason);
    if (!validUrl(url) || typeof cid !== 'string' || !cid.trim() || cid !== cid.trim() || cid.length > LIMIT.maxCid ||
        !['agree', 'disagree'].includes(stance) || reasonIdx < 0 || (reasonIdx < 3) !== (stance === 'agree') ||
        !Array.isArray(quotes) || quotes.length > LIMIT.maxQuotes || !quotes.every((s) => typeof s === 'string' && s.length <= LIMIT.maxQuote) ||
        typeof comment !== 'string' || comment.length > LIMIT.maxComment) return invalid;
    if (limited(cid)) return { ok: false, status: 429, error: '操作太频繁，请稍后再试' };
    if (!db[url]) db[url] = Object.create(null);
    db[url][cid] = { stance, reason: REASONS[reasonIdx], quotes: quotes.slice(), comment, t: now() };
    persist();
    const counts = agg(url);
    return { ok: true, agg: browser ? browserAgg(counts) : counts };
  }
  const aggs = (urls) => Object.fromEntries(urls.filter(validUrl).slice(0, LIMIT.maxUrls).map((u) => [u, agg(u)]));
  return { add, agg, aggs, persisted: () => persistOk };
}

module.exports = { createVotesStore, REASONS, LIMIT, validUrl, browserAgg };
