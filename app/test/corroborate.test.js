const assert = require('node:assert');
const C = require('../shared/corroborate.js');
const S = require('../public/signals.js');
let fi;
try { fi = require('../shared/independence.js').filterIndependent; } catch (e) { fi = null; }
// 桩：同作者排除，其余每个来源自成一簇
const stub = (t, cs) => {
  const kept = [], excluded = [];
  cs.forEach((c, i) => (c.author && c.author === t.author ? excluded.push({ ...c, reason: 'same_author' }) : kept.push({ ...c, clusterId: i })));
  return { kept, excluded };
};
const filterIndependent = fi || stub;

const claim = { id: 'c1', type: 'fact', text: '福田口岸坐东铁线到金钟约 45 分钟',
  anchors: { time: [], place: ['金钟'], org: ['福田口岸', '东铁线'], num: [{ v: '45', unit: '分钟' }], event: ['到金钟'] }, checkability: 0.9 };
const mk = (url, author, text, extra) => ({ url, title: url, author, host: url, engine: 'global', authority: 3, text, ...extra });
const good = (u, a, n) => mk(u, a, `过了福田口岸后坐东铁线。全程到金钟大约 ${n} 分钟，不算堵。`);
const cands = [
  good('a.com/1', 'A', 45), mk('b.com/2', 'B', '从福田口岸出发换东铁线，到金钟用了 50 分钟左右。'),
  mk('c.com/3', 'C', '福田口岸到东铁线再到金钟，实测 48 分钟。'),
  mk('ad.com/4', 'D', '福田口岸东铁线到金钟 45 分钟！私信咨询，加微信 wx: abc12345，仅需 99 元，限时特价，广告传媒合作。', { engine: 'zhihu' }),
  mk('zhihu.com/5', 'ME', '过了福田口岸后坐东铁线。全程到金钟大约 45 分钟，不算堵。', { engine: 'zhihu' }),
];
const answer = { id: 'ans', url: 'zhihu.com/x', engine: 'zhihu', host: 'zhihu.com', author: 'ME', text: claim.text };

// support
const sp = C.support(claim, cands[0], { topicWords: [] });
assert.ok(sp.score >= 0.6 && sp.label === 'support', JSON.stringify(sp));
assert.strictEqual(C.support(claim, mk('x', 'x', '今天天气不错。'), {}).score, 0);
// 仅命中主题词/无非主题 org => 不成立
assert.strictEqual(C.support(claim, mk('x', 'x', '到金钟 45 分钟。'), { topicWords: ['金钟'] }).score, 0);

// 营销源质量降权
const qGood = C.quality({ ...cands[0], engine: 'zhihu', text: cands[0].text + '我当时亲自去了，后来才发现很快。' }), qAd = C.quality(cands[3]);
assert.ok(qAd < qGood * 0.7, `qAd=${qAd} qGood=${qGood}`);
assert.strictEqual(C.quality({ engine: 'global', authority: 3, text: '新闻稿。' }), 0.85);

// 完整印证
const ev = C.corroborate(answer, [claim], cands, { filterIndependent, analyze: S.analyze });
assert.ok(ev.excluded.some((e) => e.reason === 'same_author'), '同作者应被排除');
assert.ok(!ev.claims[0].sources.some((s) => s.author === 'ME'));
assert.ok(ev.independentCount >= 3, `independentCount=${ev.independentCount}`);
assert.ok(ev.claims[0].S > 0.8 && ev.claims[0].S < 1, `S=${ev.claims[0].S}`);
assert.strictEqual(ev.claims[0].status, 'corroborated');
assert.ok(ev.corr > 0.7 && ev.corr <= 1 && ev.contra === 0);
// 营销源贡献低于正常源
const adSrc = ev.claims[0].sources.find((s) => s.author === 'D');
assert.ok(!adSrc || adSrc.quality < 0.5);

// 数字冲突（fact）
const bad = mk('bad.com', 'Z', '福田口岸坐东铁线到金钟，要 120 分钟。');
const cf = C.conflict(claim, bad);
assert.ok(cf.conflict, '45 vs 120 应冲突');
assert.ok(!C.conflict(claim, cands[0]).conflict);
assert.ok(!C.conflict({ ...claim, type: 'experience' }, bad).conflict, 'experience 不判冲突');
const evc = C.corroborate(answer, [claim], [bad, bad && mk('bad2.com', 'Y', '福田口岸东铁线到金钟，实际 130 分钟。')], { filterIndependent, analyze: S.analyze });
assert.ok(evc.contra > 0 && evc.claims[0].status === 'conflict', JSON.stringify(evc.claims[0]));

// 语义只补强有锚点交集的来源
const weak = mk('w.com', 'W', '福田口岸附近人很多。地铁很方便。');
const sem = new Map([[weak.url + 'c1', 0.95], [cands[2].url + 'c1', 0.95]]);
const ev2 = C.corroborate(answer, [claim], [weak], { filterIndependent, analyze: S.analyze, sem });
assert.strictEqual(ev2.claims[0].sources.length, 0, '无锚点交集不能凭空印证');

// 经验区间
const exp = { id: 'c2', type: 'experience', anchors: { org: ['罗湖口岸'], num: [{ v: '40', unit: '分钟' }], event: ['排队'], place: [], time: [] } };
const r = C.experienceRange(exp, [{ window: '排队 30 分钟' }, { window: '排队 45-60 分钟' }, { window: '排队 50 分钟' }]);
assert.strictEqual(r.text, '3 位独立过来人：排队30–60分钟');
assert.strictEqual(C.experienceRange(exp, []), null);
console.log('corroborate ok', { S: ev.claims[0].S, corr: ev.corr, n: ev.independentCount, qGood, qAd });

// 一簇只贡献最大值；经验区间显示独立簇数。
{
  const pass = (a, cs) => ({ kept: cs, excluded: [] });
  const source = (id, clusterId, minutes, authority) => ({ url: id, clusterId, engine: 'global', authority, text: `罗湖口岸排队${minutes}分钟` });
  const srcs = [source('a', 0, 20, 1), source('b', 0, 45, 4), source('c', 1, 60, 2)];
  const out = C.corroborate({}, [exp], srcs, { filterIndependent: pass });
  assert.strictEqual(out.corr, 0.744); // 1 − (1−0.6×1)×(1−0.6×0.6)
  assert.strictEqual(out.independentCount, 2);
  assert.deepStrictEqual(out.claims[0].range, { n: 2, min: 20, max: 60, unit: '分钟', text: '2 位独立过来人：排队20–60分钟' });
  assert.strictEqual(C.noisyOr([]), 0);
  assert.strictEqual(C.noisyOr([NaN, -1, 2]), 0.6);
}

// 语义补强不能跨越 0.35 门槛；主题城市与该市某个具体机构独立判定。
{
  const anchors = { org: ['深圳银行', '其他银行'], place: [], event: ['开户'], num: [{ v: '30', unit: '元' }], time: [] };
  const c = { id: 'c1', type: 'experience', anchors };
  const s = mk('a', '甲', '深圳银行开户。', { authority: 4 });
  const sem = new Map([['ac1', 1]]);
  const check = (cl, sem) => C.corroborate({}, [cl], [s], { sem, topicWords: ['深圳'] });
  assert.strictEqual(check(c).independentCount, 0);
  assert.strictEqual(check(c, sem).independentCount, 1);
  assert.strictEqual(check(c, sem).corrLexical, 0);
  const weak = { ...c, anchors: { ...anchors, org: [...anchors.org, '第三银行', '第四银行'] } };
  assert.strictEqual(check(weak, sem).independentCount, 0);
  assert.strictEqual(check(c, new Map([['ac1', NaN]])).corr, check(c).corr);
  assert.strictEqual(C.support(c, s, { question: '深圳银行开户' }).score, 0);
  const baseline = C.support(c, s).score;
  assert(C.support(c, s, { topicWords: ['开户'] }).score < baseline);
  const split = { ...c, anchors: { ...anchors, org: ['深圳银行'], num: [], time: ['去年冬季', '前年冬季', '当年冬季'] } };
  assert(C.support(split, { text: '去年冬季前年冬季当年冬季。间隔。间隔。间隔。深圳银行开户。' }).score > 0);
}

// 机构和事件都匹配时才判 fact 冲突；冲突原文可追溯且不贡献支持分。
{
  const fact = { type: 'fact', id: 'c1', anchors: { org: ['汇丰'], event: ['开户'], num: [{ v: '1200', unit: '元' }], time: ['2024年'] } };
  const src = (text) => mk('f', '甲', '汇丰开户' + text, { authority: 4 });
  assert(C.support(fact, src('存入1,200元')).score > 0.6);
  assert.strictEqual(C.conflict(fact, src('存入1,200元')).conflict, false);
  assert.strictEqual(C.conflict(fact, src('收到2025份报告')).conflict, false);
  assert(C.conflict(fact, src('始于2025年')).conflict);
  assert.strictEqual(C.conflict({ ...fact, anchors: { ...fact.anchors, event: [] } }, src('存入9,000元')).conflict, false);
  assert(C.conflict({ ...fact, anchors: { ...fact.anchors, num: [{ v: '0', unit: '元' }] } }, src('实付50元')).conflict);
  const cv = C.corroborate({}, [fact], [src('2024年存入9,000元')]);
  assert.strictEqual(cv.claims[0].status, 'conflict');
  assert.strictEqual(cv.claims[0].sources[0].support, 0);
  assert(cv.claims[0].sources[0].window.includes('9,000元'));
  assert.strictEqual(cv.corr, 0);
  assert.strictEqual(cv.independentCount, 0);
  assert.strictEqual(C.experienceRange({ anchors: { num: [{ unit: '分' }] } }, [{ window: '排队30分钟' }]), null);
}

// 服务器抽取的主题词随断言传输，浏览器只给 claim 和 sem 时也使用同一门控。
{
  const { extractClaims } = require('../shared/claims');
  const c = extractClaims('我去年在深圳租房，押金交了2400元。', { question: '深港租房' })[0];
  const roundTrip = JSON.parse(JSON.stringify(c));
  assert(roundTrip.topicWords.includes('深圳'));
  const source = mk('s', '甲', '深圳租房，押金交了2400元。');
  assert.equal(C.support(roundTrip, source).score, 0);
  assert.equal(C.corroborate({}, [roundTrip], [source], { sem: new Map([['sc1', 1]]) }).independentCount, 0);
}
