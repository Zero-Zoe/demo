// 最小回归测试：亲历样例应显著高于模板样例；常见误判不应出现
const assert = require('node:assert');
const S = require('../public/signals.js');
const good = S.analyze('我是 2022 年二战上岸的。一战考了 338，差国家线 7 分，当时在学校门口租了个 800 块一个月的单间。后来复盘才发现，专业课真题我只刷了一遍。最后考了 381，现在在南京读研二。说实话不后悔。');
const bad = S.analyze('首先，考研二战是否值得，因人而异。其次，很多人认为二战压力很大，但一般来说，只要方法得当就能成功。综上所述，建议大家结合自身情况做出选择。希望以上内容对你有帮助！');
assert.ok(good.score >= 75, `good=${good.score}`);
assert.ok(bad.score <= 15, `bad=${bad.score}`);
assert.ok(!S.analyze('考研三战值得吗').spans.some((s) => s.id === 'time'), '考研三战 不应被识别为时间');
assert.ok(S.highlight('<b>我</b>', []).includes('&lt;b&gt;'), 'highlight 必须转义 HTML');
console.log('ok', { good: good.score, bad: bad.score });

const marked = S.highlight('甲乙', [{ id: 'A&B', kind: '+', start: 0, end: 1 }]);
assert.strictEqual(marked, '<mark class="sig sig-pos" data-sig="A&amp;B">甲</mark>乙');
assert.strictEqual(S.highlight('原文', [null, { start: -1, end: 1 }, { start: 1, end: 4 }]), '原文');
