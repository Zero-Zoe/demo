// 可选增强：OpenAlex 论文 + Wayback 最早快照。各 3s 超时，失败一律返回空，不抛错。
const TIMEOUT = 3000;

async function getJson(fetchImpl, url) {
  try {
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT), headers: { 'User-Agent': 'kanshan-wenwen/2.0' } });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

async function papers(query, fetchImpl) {
  if (!query) return [];
  const d = await getJson(fetchImpl, `https://api.openalex.org/works?${new URLSearchParams({ search: query, 'per-page': '2' })}`);
  if (!Array.isArray(d?.results)) return [];
  return d.results.filter((w) => typeof (w?.display_name || w?.title) === 'string').slice(0, 2).map((w) => ({ title: w.display_name || w.title || '', year: w.publication_year || null, doi: w.doi || '' })).filter((p) => p.title);
}

async function firstSeen(url, fetchImpl) {
  if (!url) return null;
  const d = await getJson(fetchImpl, `https://archive.org/wayback/available?${new URLSearchParams({ url, timestamp: '19960101' })}`);
  const c = d?.archived_snapshots?.closest;
  if (!c?.available) return null;
  try {
    const link = new URL(c.url);
    if (['http:', 'https:'].includes(link.protocol) && !link.username && !link.password)
      return { url: link.href, ts: String(c.timestamp || '') };
  } catch { /* 快照地址无效 */ }
  return null;
}

async function getExtras({ query, url, fetchImpl = globalThis.fetch } = {}) {
  const [p, f] = await Promise.all([papers(query, fetchImpl).catch(() => []), firstSeen(url, fetchImpl).catch(() => null)]);
  // 只保留与问题真正相关的文献（标题与问题共享 ≥2 个二元组），宁缺毋滥
  const grams = (t) => { const g = new Set(); const x = String(t || '').replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, ''); for (let i = 0; i < x.length - 1; i++) g.add(x.slice(i, i + 2)); return g; };
  const qg = grams(query);
  const relevant = (p || []).filter((x) => [...grams(x.title)].filter((g) => qg.has(g)).length >= 2);
  return { papers: relevant, firstSeen: f };
}

module.exports = { getExtras, papers, firstSeen, TIMEOUT };
