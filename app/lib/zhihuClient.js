// 知乎开放平台搜索客户端：全局串行队列 + 退避重试 + LRU 缓存 + 日预算。零依赖。
// 秘钥读取顺序：process.env.ZHIHU_ACCESS_SECRET → 应用根目录 .zhihu-secret 文件（AiWorks「秘钥写入文件构建」方式，已 gitignore）。
// 可被 opts.secret 覆盖用于测试；绝不写入日志/响应。
function loadSecret() {
  if (process.env.ZHIHU_ACCESS_SECRET) return process.env.ZHIHU_ACCESS_SECRET.trim();
  try { return require('fs').readFileSync(require('path').join(__dirname, '..', '.zhihu-secret'), 'utf8').trim(); } catch (_) { return ''; }
}
const crypto = require('node:crypto');

const API = 'https://developer.zhihu.com/api/v1/content';
const ENDPOINT = { zhihu: 'zhihu_search', global: 'global_search' };
const CONST = { MIN_GAP_MS: 300, BACKOFF_MS: [800, 1600], CACHE_TTL: 6 * 3600e3, CACHE_MAX: 500, DAILY_LIMIT: { zhihu: 3500, global: 3500 }, TIMEOUT_MS: 15000, RATE_CODE: 30001 };

class BudgetError extends Error {
  constructor(engine) { super(`${engine} 搜索今日软上限已用完`); this.name = 'BudgetError'; this.engine = engine; }
}

const stripUtm = (u = '') => {
  try {
    const x = new URL(u);
    for (const k of [...x.searchParams.keys()]) if (/^utm_/i.test(k) || k === 'share_code') x.searchParams.delete(k);
    return x.toString().replace(/\?$/, '');
  } catch { return String(u).split('?')[0]; }
};
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };

// 开放平台原始条目 → §2.2 Item
function toItem(raw, engine, rank) {
  const url = stripUtm(raw.Url);
  const cid = raw.ContentID ? String(raw.ContentID) : '';
  return {
    id: engine[0] + ':' + (cid || crypto.createHash('md5').update(url).digest('hex').slice(0, 12)),
    engine, url, host: hostOf(url),
    title: String(raw.Title || '').replace(/\s*-\s*知乎$/, ''),
    author: String(raw.AuthorName || '匿名用户'),
    contentType: String(raw.ContentType || ''),
    text: typeof raw.ContentText === 'string' ? raw.ContentText : '',
    votes: Number(raw.VoteUpCount) || 0,
    editTime: Number(raw.EditTime) || 0,
    authority: Number(raw.AuthorityLevel) || 0,
    rank,
  };
}

function createClient({ secret = loadSecret(), fetchImpl = globalThis.fetch, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), limits = {}, timeoutMs = CONST.TIMEOUT_MS } = {}) {
  const limit = { ...CONST.DAILY_LIMIT, ...limits };
  const cache = new Map(); // key -> {t, items}（Map 插入序即 LRU 序）
  const used = { day: '', zhihu: 0, global: 0 };
  const pending = new Map();
  let chain = Promise.resolve();
  let lastCall = 0;

  const today = () => new Date(now() + 8 * 3600e3).toISOString().slice(0, 10); // 北京日
  const roll = () => { const d = today(); if (used.day !== d) { used.day = d; used.zhihu = 0; used.global = 0; } };
  const budget = () => { roll(); return { day: used.day, zhihu: { used: used.zhihu, limit: limit.zhihu }, global: { used: used.global, limit: limit.global } }; };

  async function rawCall(engine, query, count) {
    roll();
    if (used[engine] >= limit[engine]) throw new BudgetError(engine);
    used[engine]++;
    const url = `${API}/${ENDPOINT[engine]}?${new URLSearchParams({ Query: query, Count: String(count) })}`;
    const r = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${secret}`, 'X-Request-Timestamp': String(Math.floor(now() / 1000)), 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
    const data = await r.json().catch(() => null);
    if (!r.ok || (data?.Code !== undefined && data.Code !== 0)) {
      const quota = /quota|额度/i.test(String(data?.Message || ''));
      const err = new Error(quota ? 'quota' : 'upstream error');
      err.status = quota ? 429 : r.status;
      err.code = Number(data?.Code);
      throw err;
    }
    if (!Array.isArray(data?.Data?.Items)) throw new Error('invalid upstream response');
    return data;
  }

  // 串行执行：任意两次上游调用间隔 ≥ MIN_GAP_MS；30001 退避 0.8s→1.6s 重试 1 次（共最多 2 次重试等待值）
  function enqueue(fn) {
    const run = chain.then(async () => {
      const wait = lastCall + CONST.MIN_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      try { return await fn(); } finally { lastCall = Date.now(); }
    });
    chain = run.catch(() => {});
    return run;
  }

  async function search(engine, query, { count = 10 } = {}) {
    if (!Object.hasOwn(ENDPOINT, engine)) throw new Error('unknown engine');
    const key = `${engine}|${count}|${query}`;
    const hit = cache.get(key);
    if (hit && now() - hit.t < CONST.CACHE_TTL) { cache.delete(key); cache.set(key, hit); return { items: hit.items.map((x) => ({ ...x })), cached: true }; }
    if (pending.has(key)) {
      const items = await pending.get(key);
      return { items: items.map((x) => ({ ...x })), cached: true };
    }
    const job = enqueue(async () => {
      let data;
      try { data = await rawCall(engine, query, count); } catch (e) {
        if (e?.code !== CONST.RATE_CODE) throw e;
        await sleep(CONST.BACKOFF_MS[0]);
        data = await rawCall(engine, query, count);
      }
      const items = data.Data.Items.filter((r) => {
        if (typeof r?.Url !== 'string') return false;
        try {
          const u = new URL(r.Url);
          return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password;
        } catch { return false; }
      }).slice(0, count).map((r, i) => toItem(r, engine, i));
      cache.set(key, { t: now(), items });
      if (cache.size > CONST.CACHE_MAX) cache.delete(cache.keys().next().value);
      return items;
    });
    pending.set(key, job);
    try {
      const items = await job;
      return { items: items.map((x) => ({ ...x })), cached: false };
    } finally { pending.delete(key); }
  }

  return { search, budget, hasCredential: () => Boolean(secret) };
}

module.exports = { createClient, BudgetError, toItem, stripUtm, CONST };
