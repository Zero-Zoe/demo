const assert = require('node:assert');
const Sc = require('../shared/score.js');
const sum = (r) => Math.round(r.parts.reduce((s, p) => s + p.pts, 0) * 100) / 100;

let r = Sc.finalScore({ E: 70, corr: 0.9, corrLexical: 0.8, contra: 0.1, copy: 0, llm: 3, n: 3, human: { solid: 3, fake: 1 } });
assert.strictEqual(r.total, sum(r));
assert.strictEqual(r.total, 70 + 13.5 - 1.2 + 3);
assert.ok(Math.abs(r.modelPts - (15 * 0.1 + 3)) < 0.01);
assert.ok(r.badges.some((b) => b.id === 'corroborated'));
assert.ok(r.badges.some((b) => b.id === 'knowledge'));

// 截断也满足 parts 之和 = total
r = Sc.finalScore({ E: 98, corr: 1, corrLexical: 1, contra: 0, llm: 5 });
assert.strictEqual(r.total, 100); assert.strictEqual(sum(r), 100);
r = Sc.finalScore({ E: 5, corr: 0, contra: 1, copy: 1 });
assert.strictEqual(r.total, 0); assert.strictEqual(sum(r), 0);
assert.ok(r.badges.some((b) => b.id === 'doubt'));

// modelPts 上限；L 被夹到 ±5
r = Sc.finalScore({ E: 50, corr: 1, corrLexical: 0, llm: 99 });
assert.ok(Math.abs(r.modelPts) <= 20 && r.modelPts === 20, r.modelPts);
assert.ok(Sc.finalScore({ E: 50, llm: -99 }).parts.find((p) => p.id === 'llm').pts === -5);
// 真知识需要 真人不实 ≤ 扎实
r = Sc.finalScore({ E: 80, corr: 1, corrLexical: 1, n: 2, human: { solid: 0, fake: 2 } });
assert.ok(!r.badges.some((b) => b.id === 'knowledge'));

assert.strictEqual(Sc.rankKey(80, 0.5), 0.7 * 80 + 15);
assert.strictEqual(Sc.humanScore({ solid: 1, fake: 1 }).status, 'pending');
assert.strictEqual(Sc.humanScore({ solid: 3, logic: 1, agree: 1, fake: 1, fallacy: 1, oppose: 1 }).score, 6 + 1 + 1 - 2 - 1 - 1);
console.log('score ok');

// 每项以百分之一分记账，正负截断及模型两端的上限。
for (const E of [-1, 0.014, 45.765, 99.999, 102]) {
  for (const llm of [-99, -2.345, 0, { L: 4.995 }, 99]) {
    for (const corr of [0, 0.333, 1]) {
      const x = Sc.finalScore({ E, corr, corrLexical: 1 - corr, contra: 0.777, llm, copy: 1 });
      assert.strictEqual(x.parts.reduce((s, p) => s + Math.round(100 * p.pts), 0), Math.round(x.total * 100));
      assert(x.total >= 0 && x.total <= 100 && Math.abs(x.modelPts) <= Sc.CONST.modelPtsMax);
    }
  }
}
assert.strictEqual(Sc.finalScore({ corr: 0, corrLexical: 1, llm: -99 }).modelPts, -20);

assert.strictEqual(Sc.finalScore({ E: 70, copy: '0' }).total, 70);
assert.strictEqual(Sc.finalScore({ E: 70, copy: true }).total, 60);
