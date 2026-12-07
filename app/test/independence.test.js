const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const I = require('../shared/independence.js');
const G = path.join(__dirname, '../../research/sources/global');

// 基础函数
assert.strictEqual(I.jaccard('abcdefghij', 'abcdefghij'), 1);
assert(I.jaccard('abcdefghij', 'klmnopqrst') === 0);
assert.strictEqual(I.lcsLen('xxabcdefyy', 'zzabcdefww'), 6);
assert.deepStrictEqual(I.numberFingerprint('450所高校1878位开发者435份作品，2026年9月19日，3个').sort(), ['1878位', '435份', '450所'].sort());
assert.strictEqual(I.normalizeTitle('知乎黑客松收官 - TechWeb'), I.normalizeTitle('知乎黑客松收官_搜狐'));
{ // 性能：1000 字 LCS < 20ms
  const a = '深港通勤体验各不相同'.repeat(100), b = '跨城上班路上的见闻'.repeat(100);
  const t = process.hrtime.bigint(); I.lcsLen(a, b);
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  console.log('lcsLen 1000x1000 ms=', ms.toFixed(1)); assert(ms < 20);
}

// 排除规则
{
  const t = { engine: 'zhihu', id: '1', url: 'u1', author: '甲', text: '我在深圳租房三年，房东每年涨租金，押金被扣了两千块，最后只能走法律程序。'.repeat(2) };
  const cands = [
    { engine: 'zhihu', id: '1', url: 'u1', author: '乙', text: 'x' },
    { engine: 'zhihu', id: '2', url: 'u2', author: '甲', text: '完全不同的内容讲驾照科目二' },
    { engine: 'zhihu', id: '3', url: 'u3', author: '丙', text: t.text },
    { engine: 'global', id: '4', url: 'http://a.com/1', host: 'a.com', author: '甲', text: '另一篇讲银行开户的内容，与上面无关。' },
    { engine: 'zhihu', id: '5', url: 'u5', author: '匿名用户', text: '匿名用户甲写的无关内容关于考研复试经历。' },
    { engine: 'zhihu', id: '6', url: 'u6', author: '匿名用户', text: '匿名用户乙写的无关内容关于裸辞后的生活。' },
  ];
  const r = I.filterIndependent(t, cands);
  const why = Object.fromEntries(r.excluded.map((e) => [e.id, e.reason]));
  assert.deepStrictEqual(why, { 1: 'self', 2: 'same_author', 3: 'reprint' });
  assert.deepStrictEqual(r.kept.map((k) => k.id), ['4', '5', '6']);
  assert.strictEqual(r.clusters.length, 3);
}

// 通稿聚簇：共享 450所/1878位/435份 的几篇必须同簇
{
  const items = JSON.parse(fs.readFileSync(path.join(G, '知乎黑客松_获奖名单_2026_fc627073ab.json'), 'utf8')).Data.Items;
  const target = { engine: 'zhihu', id: 'T', url: 'T', author: '某人', text: '我参加了黑客松，做了一个小工具。' };
  const r = I.filterIndependent(target, items);
  const idx = items.map((it, i) => (/450所/.test(it.ContentText) && /1878位/.test(it.ContentText) && /435份/.test(it.ContentText) ? i : -1)).filter((i) => i >= 0);
  console.log('通稿篇数', idx.length, '总条数', items.length, '簇数', r.clusters.length);
  assert(idx.length >= 3, '样例应含 ≥3 篇通稿');
  const cl = r.clusters.find((c) => c.includes(idx[0]));
  assert(idx.every((i) => cl.includes(i)), '通稿必须同簇');
  assert(r.clusters.length < items.length);
}
console.log('independence.test.js OK');

{
  const t = { id: 'z:123', author: '林小舟', engine: 'zhihu', host: 'zhihu.com' };
  const items = [
    { id: 'g:123', engine: 'global' },
    { id: 'a', author: '林小舟', engine: 'global', host: 'other.example' },
    { id: 'b', author: '乙', engine: 'pool' },
    { id: 'c', author: '乙', engine: 'zhihu' },
    { id: 'c', author: '丙', engine: 'zhihu' },
    { id: 'd', author: '林小明', engine: 'pool' },
  ];
  const { excluded, clusters } = I.filterIndependent(t, items);
  assert.deepStrictEqual(excluded.map((x) => x.reason), ['self', 'same_upstream']);
  assert.deepStrictEqual(clusters, [[1], [2, 3, 4]]);
  const tail = '双方逐字相同的一段原文'.repeat(4);
  const reprint = I.filterIndependent({ text: '甲'.repeat(2700) + tail }, [{ text: '乙'.repeat(2700) + tail }]);
  assert.strictEqual(reprint.excluded[0].reason, 'reprint');
}

{
  const article = { Url: 'https://alpha.example/1', AuthorName: '林小舟' };
  const other = { Url: 'https://beta.example/2', AuthorName: '林小舟' };
  assert.equal(I.filterIndependent(article, [other]).kept.length, 1);
  assert.equal(I.filterIndependent(article, [{ ...other, Url: 'https://alpha.example/2' }]).excluded[0].reason, 'same_author');
}
