const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const Claims = require('../shared/claims.js');
const S = path.join(__dirname, '../../research/sources/samples');
const load = (f) => JSON.parse(fs.readFileSync(path.join(S, f), 'utf8')).Data.Items;
const questions = fs.readFileSync(path.join(S, 'queries.txt'), 'utf8').trim().split('\n').map((l) => l.replace(/^\d+\s*/, ''));

let total = 0, hit = 0, withClaims = 0;
for (let n = 1; n <= 6; n++) {
  const q = questions[n - 1];
  const pool = ['a', 'b'].flatMap((k) => load(`z${n}-${k}.json`));
  const texts = pool.map((p) => p.ContentText);
  for (const it of pool) {
    const cs = Claims.extractClaims(it.ContentText, { question: q, pool: texts });
    total++;
    assert(cs.length <= 3);
    for (const c of cs) {
      assert.strictEqual(it.ContentText.slice(c.start, c.end), c.text, '断言必须是原文子串');
      assert(['experience', 'fact'].includes(c.type));
      assert(c.checkability >= 0 && c.checkability <= 1);
      const qs = Claims.buildQueries(c, q);
      assert(qs.zhihu.length > 0 && qs.zhihu.length <= 20 && qs.global.length <= 20, JSON.stringify(qs));
    }
    if (cs.length) withClaims++;
    if (cs.some((c) => Claims.kindsOf(c.anchors).length >= 2)) hit++;
  }
}
const cov = hit / total;
console.log(`claim coverage (>=2 anchor kinds): ${hit}/${total} = ${(cov * 100).toFixed(1)}%  (any claim: ${withClaims})`);
assert(cov >= 0.8, 'coverage < 80%');

// 主题词降权：z1-a 中“深圳”“香港”
{
  const pool = load('z1-a.json').map((p) => p.ContentText);
  const sent = '2023年我在深圳福田租房，每月花16500港币。';
  const a = Claims.extractClaims(sent, { question: '', pool: [] })[0];
  const b = Claims.extractClaims(sent, { question: questions[0], pool })[0];
  assert(a && b);
  assert(b.checkability < a.checkability, `主题词应降权 ${a.checkability} -> ${b.checkability}`);
  const withTheme = Claims.extractClaims(pool[0], { question: questions[0], pool });
  assert(withTheme.every((c) => c.checkability <= 1));
}

// 类型判定与锚点
{
  const f = Claims.extractClaims('2026年9月19日，知乎黑客松校园新锐季在北京收官，共收到435份参赛作品。', {});
  assert.strictEqual(f[0].type, 'fact');
  assert(f[0].anchors.num.some((n) => n.v === '435' && n.unit === '份'));
  const e = Claims.extractClaims('去年我在深圳办理了汇丰银行开户，前后花了3天。', {});
  assert.strictEqual(e[0].type, 'experience');
  assert(Claims.anchorsOf('汇丰银行开户花了3天').org.length === 1);
  assert.deepStrictEqual(Claims.extractClaims('', {}), []);
}
console.log('claims.test.js OK');

// UTF-16 偏移可直接交给浏览器 slice；长句后半段、换行与重复原文均保留。
{
  const tail = '我去年在深圳租房付了2万元，通勤需要45分钟。';
  const text = '序'.repeat(119) + '🙂' + tail + '\r\n  ' + tail;
  const claims = Claims.extractClaims(text);
  assert.strictEqual(claims.length, 2);
  for (const c of claims) {
    assert.strictEqual(text.slice(c.start, c.end), c.text);
    assert(!/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/u.test(c.text));
    assert.deepStrictEqual(c.anchors.num, [{ v: '2', unit: '万元' }, { v: '45', unit: '分钟' }]);
    for (const a of Claims.scanAnchors(c.text)) assert.strictEqual(text.slice(c.start + a.start, c.start + a.end), a.text);
  }
  assert(claims[0].end < claims[1].start);
  const sent = '我在深圳租房花了800元。';
  assert(Claims.extractClaims(sent, { pool: ['深圳租房', '深圳租房'] })[0].checkability < Claims.extractClaims(sent)[0].checkability);
}
