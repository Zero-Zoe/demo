#!/usr/bin/env node
/* 预热快照：对示例问题跑一遍 search + Top-N verify，写入 public/snapshots/。
 * 用法：先启动服务（需要凭证），再运行 `node scripts/prewarm.js [http://localhost:3000] [topN]`
 * 输出：public/snapshots/<slug>.json（{query, items, evidence:{id:Evidence}, extras:{id:{papers,firstSeen}}, generatedAt}）
 *       public/snapshots/index.json（[{slug, query, label}]）
 */
'use strict';
const fs = require('fs');
const path = require('path');

const BASE = process.argv[2] || 'http://localhost:3000';
const TOP = Number(process.argv[3] || 3);
const OUT = path.join(__dirname, '..', 'public', 'snapshots');

const EXAMPLES = [
  { slug: 'shenzhen-bay-port', label: '深圳湾口岸过关', query: '深圳湾口岸过关要多久' },
  { slug: 'shenzhen-hk-commute', label: '深港跨境通勤', query: '深港跨境通勤是什么体验' },
  { slug: 'hk-bank-account', label: '内地人开港卡', query: '在深圳工作的人怎么开香港银行卡' },
  { slug: 'hk-renting', label: '香港租房', query: '在香港租房是什么体验' },
  { slug: 'shenzhen-renting', label: '深圳租房踩坑', query: '深圳租房踩过哪些坑' },
  { slug: 'kaoyan-second-try', label: '考研二战', query: '考研二战是一种什么体验' },
];

let Score = null;
try { Score = require('../shared/score.js'); } catch (_) { /* 退化为服务端顺序 */ }

async function getJSON(url, fetchImpl) {
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error('请求失败');
  return r.json();
}

function topIds(items, n) {
  const key = (it) => (Score && Score.rankKey ? Score.rankKey(it.E ?? it.score ?? 0, it.rel ?? 0) : -(it.rank ?? 0));
  return [...items].sort((a, b) => key(b) - key(a)).slice(0, n).map((it) => it.id);
}

async function prewarm({ base = BASE, out = OUT, fetchImpl = fetch, examples = EXAMPLES } = {}) {
  fs.mkdirSync(out, { recursive: true });
  const index = [];
  for (const ex of examples) {
    const q = encodeURIComponent(ex.query);
    try {
      const s = await getJSON(`${base}/api/search?q=${q}`, fetchImpl);
      if (!Array.isArray(s?.items)) throw new Error('搜索结果格式无效');
      const evidence = {}, extras = {};
      for (const id of topIds(s.items, TOP)) {
        const v = await getJSON(`${base}/api/verify?q=${q}&id=${encodeURIComponent(id)}`, fetchImpl);
        evidence[id] = v.evidence || v;
        try { extras[id] = await getJSON(`${base}/api/extras?q=${q}&id=${encodeURIComponent(id)}`, fetchImpl); } catch (_) { /* 可选 */ }
      }
      const snap = { query: ex.query, items: s.items, evidence, extras, generatedAt: new Date().toISOString() };
      const dest = path.join(out, `${ex.slug}.json`);
      fs.writeFileSync(dest + '.' + process.pid + '.tmp', JSON.stringify(snap));
      fs.renameSync(dest + '.' + process.pid + '.tmp', dest);
      console.log(`✓ ${ex.label}: ${s.items.length} 条，印证 ${Object.keys(evidence).length} 条`);
    } catch {
      console.error(`✗ ${ex.label}：预热失败`);
    }
    if (fs.existsSync(path.join(out, `${ex.slug}.json`))) index.push({ slug: ex.slug, query: ex.query, label: ex.label });
  }
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(index, null, 2));
  console.log(`写入 ${index.length} 份快照`);
}

if (require.main === module) prewarm().catch(() => { console.error('预热未完成'); process.exitCode = 1; });
module.exports = { prewarm };
