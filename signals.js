// 亲历信号引擎：纯规则、可解释、在浏览器端运行（端侧、零成本、零延迟）。
// 原则：只寻找“亲身经历的证据”，不判断“是不是 AI 写的”。每一分都能指回原文中的句子。
(function (root) {
  const P = (re) => new RegExp(re, 'g');

  // kind: + 加分（亲历证据）  - 扣分（模板化/泛化/导流）
  const SIGNALS = [
    { id: 'first', kind: '+', icon: '🙋', label: '第一人称经历', w: 1.2, cap: 4,
      re: P('(我|俺|本人|我们)(当时|那时|那会儿|去年|前年|曾经|自己|亲自|刚|也|就|还|一直|第一次|后来)?[^，。！？；\\n]{0,8}?(了|过)(?![解])'),
      tip: '用“我……了/过”讲出自己做过的事' },
    { id: 'time', kind: '+', icon: '🕒', label: '具体时间', w: 1.0, cap: 3,
      re: P('((19|20)\\d{2}\\s*年|\\d{1,2}\\s*月份?|去年|前年|上个?月|上周|那年|那天|那会儿?|大[一二三四](?![学家])|(?<!考)研[一二三](?![战究])|高[一二三](?![级])|初[一二三](?![级])|\\d+\\s*(年|个月|周|天)(前|后|之后|以后)|当时)'),
      tip: '写清事情发生在什么时候（哪一年、大几、多久之后）' },
    { id: 'num', kind: '+', icon: '🔢', label: '具体数字', w: 0.8, cap: 4,
      re: P('\\d+(\\.\\d+)?\\s*(万|千|元|块|k|K|w|W|分|小时|个月|年|周|天|次|斤|公斤|kg|平米?|%|倍|岁|篇|家|个)'),
      tip: '给出具体数字：花了多少钱、多长时间、考了多少分' },
    { id: 'place', kind: '+', icon: '📍', label: '具体地点/机构', w: 0.8, cap: 3,
      re: P('(北京|上海|广州|深圳|香港|澳门|杭州|成都|重庆|南京|武汉|西安|苏州|东莞|珠海|佛山|天津|长沙|郑州|厦门|新加坡|东京|伦敦|纽约|[\\u4e00-\\u9fa5]{1,5}(医院|大学|学院|公司|银行|小区|地铁站|口岸|中学|小学|工厂|门店|驾校))'),
      tip: '写出在哪里发生（城市、学校、医院、公司类型）' },
    { id: 'process', kind: '+', icon: '🧭', label: '过程与转折', w: 0.9, cap: 4,
      re: P('(后来|没想到|一开始|刚开始|起初|直到|终于|才发现|才知道|才意识到|踩坑|踩雷|吃了亏|折腾|硬着头皮|第二天|第一次)'),
      tip: '讲讲过程：一开始怎么想、后来发生了什么、踩了什么坑' },
    { id: 'outcome', kind: '+', icon: '🏁', label: '结局/现状', w: 1.1, cap: 2,
      re: P('((现在|如今|目前)(我|已经|还|的我|依然|仍然)|最后(我|还是|决定|选择)|结果(是|就|发现)|最终(我|还是)|后悔|庆幸|值了|不后悔)'),
      tip: '交代结果：现在怎么样了，后悔还是庆幸' },
    { id: 'proof', kind: '+', icon: '🧾', label: '可核对的凭证', w: 1.2, cap: 2,
      re: P('(如图|附图|上图|下图|截图|照片|聊天记录|发票|账单|体检报告|成绩单|录取通知|工资条|合同)'),
      tip: '如果方便，附上截图/照片/票据（注意打码）' },

    { id: 'template', kind: '-', icon: '🧱', label: '模板化连接词', w: 0.7, cap: 6,
      re: P('(首先|其次|再次|此外|另外，|总之|综上所述|总的来说|总而言之|值得注意的是|需要注意的是|不可否认|与此同时|换句话说|简而言之|一方面|另一方面|具体来说|综合来看)'),
      tip: '少用“首先/其次/综上所述”，换成你自己的说话方式' },
    { id: 'generic', kind: '-', icon: '🌫️', label: '泛化表述', w: 0.6, cap: 5,
      re: P('(很多人|大多数人|大部分人|一般来说|通常来说|通常情况下|建议大家|每个人都|因人而异|具体情况具体分析|见仁见智|仁者见仁)'),
      tip: '把“很多人”换成“我/我身边的某某”' },
    { id: 'aiish', kind: '-', icon: '🪄', label: '套话腔', w: 0.8, cap: 4,
      re: P('(希望(以上|这些|对你|能帮)|以下是|让我们一起|在当今|随着[^，。]{1,12}的(发展|普及|进步)|赋能|全方位|多维度|深度解析|干货满满|不仅[^，。]{1,15}更)'),
      tip: '删掉“希望对你有帮助”“随着……的发展”这类开场/收尾套话' },
    { id: 'promo', kind: '-', icon: '📢', label: '营销导流', w: 1.0, cap: 3,
      re: P('(私信|关注我|点赞收藏|戳链接|点击链接|优惠券|下单|好物推荐|种草|vx|VX|[Vv]信|加[Vv]|加微信?|公众号|咨询|扫码|二维码|主页有|评论区留)'),
      tip: '' },
    { id: 'contact', kind: '-', icon: '☎️', label: '联系方式', w: 1.8, cap: 2,
      re: P('(1[3-9]\\d[\\s-]?\\d{4}[\\s-]?\\d{4}|(微信|wx|WX|vx|VX|QQ|qq|电话|手机|热线)\\s*[:：]?\\s*[A-Za-z0-9_-]{5,}|[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\\.[a-z]{2,})'),
      tip: '' },
    { id: 'ad', kind: '-', icon: '📺', label: '广告/传媒腔', w: 1.0, cap: 3,
      re: P('(广告传媒|传媒有限公司|文化传媒|品牌策划|代运营|代写|代考|包过|保过|软文|推广合作|商务合作|招商加盟|免费领取)'),
      tip: '' },
    { id: 'price', kind: '-', icon: '🏷️', label: '价格诱导', w: 1.0, cap: 3,
      re: P('(仅需|低至|限时|特价|秒杀|折扣|[0-9]+\\s*折|立减|首单|惊爆价|薅羊毛|抄底价|包邮)'),
      tip: '' },
  ];

  // 句长变异系数 CV = std/mean；句数 ≥5 且 CV < cvLow 时线性扣到 −5
  const BURST = { minSentences: 5, cvLow: 0.3, maxPenalty: 5 };
  function burstiness(text) {
    const lens = text.split(/[。！？!?\n；;]+/).map((t) => t.replace(/\s/g, '').length).filter((n) => n > 0);
    if (lens.length < BURST.minSentences) return { n: lens.length, cv: null, pen: 0 };
    const mean = lens.reduce((a, b) => a + b, 0) / lens.length;
    const cv = Math.sqrt(lens.reduce((a, b) => a + (b - mean) ** 2, 0) / lens.length) / mean;
    const pen = cv >= BURST.cvLow ? 0 : Math.min(BURST.maxPenalty, Math.round(((BURST.cvLow - cv) / BURST.cvLow) * BURST.maxPenalty * 10) / 10 || 0);
    return { n: lens.length, cv: +cv.toFixed(2), pen };
  }

  function analyze(text) {
    text = String(text || '');
    const spans = [];
    const parts = [];
    let raw = 0;
    const posKinds = new Set();
    for (const s of SIGNALS) {
      s.re.lastIndex = 0;
      const ms = [...text.matchAll(s.re)].filter((m) => m[0].trim());
      if (!ms.length) continue;
      const counted = Math.min(ms.length, s.cap);
      // 递减收益：同一类证据越多，边际加分越少
      let contrib = 0;
      for (let i = 0; i < counted; i++) contrib += s.w / (1 + i * 0.5);
      contrib = s.kind === '+' ? contrib : -contrib;
      raw += contrib;
      if (s.kind === '+') posKinds.add(s.id);
      parts.push({ id: s.id, kind: s.kind, icon: s.icon, label: s.label, count: ms.length, contrib: +contrib.toFixed(2), examples: ms.slice(0, 3).map((m) => m[0]) });
      for (const m of ms) spans.push({ start: m.index, end: m.index + m[0].length, id: s.id, kind: s.kind });
    }
    // 证据多样性：同时具备“人-时-地-事-果”中的多项，才像一段真实经历
    const diversity = posKinds.size;
    const bonus = diversity >= 5 ? 2 : diversity >= 4 ? 1.2 : diversity >= 3 ? 0.5 : 0;
    if (bonus) parts.push({ id: 'diversity', kind: '+', icon: '🧩', label: `证据多样（${diversity} 类）`, count: diversity, contrib: bonus, examples: [] });
    raw += bonus;
    // 第一人称是亲历的前提：没有“我”的叙述，再多数字也只是资料
    if (!posKinds.has('first')) { raw -= 1.5; parts.push({ id: 'nofirst', kind: '-', icon: '👤', label: '缺少第一人称经历', count: 0, contrib: -1.5, examples: [] }); }
    let score = Math.round(100 / (1 + Math.exp(-(raw - 3.2) / 1.8)));
    // 节奏单一：句长变异系数过低（GPTZero burstiness），最多 −5 分
    const bur = burstiness(text);
    if (bur.pen > 0) {
      score = Math.max(0, score - bur.pen);
      parts.push({ id: 'burst', kind: '-', icon: '〰️', label: '节奏单一', count: bur.n, contrib: -bur.pen, unit: 'pts', reason: `${bur.n} 句句长变异系数 ${bur.cv}（<${BURST.cvLow}），行文节奏过于均匀`, examples: [] });
    }
    parts.sort((a, b) => Math.abs(b.contrib) - Math.abs(a.contrib));
    return { score, raw: +raw.toFixed(2), parts, spans, card: extractCard(text), missing: SIGNALS.filter((s) => s.kind === '+' && !posKinds.has(s.id) && s.tip) };
  }

  const firstMatch = (text, re) => { const m = text.match(re); return m ? m[0].trim() : ''; };
  function extractCard(text) {
    const sentences = text.split(/(?<=[。！？!?\n])/).map((s) => s.trim()).filter(Boolean);
    const who = firstMatch(text, /(我是|作为(一名|一个|一位)?|本人是?)[^，。！？；\n]{2,16}/);
    const when = firstMatch(text, /((19|20)\d{2}\s*年[^，。！？\n]{0,6}|大[一二三四](?![学家])|(?<!考)研[一二三](?![战究])|\d+\s*(年|个月)(前|后))/);
    const outcome = sentences.find((s) => /(现在|如今|目前|最后|结果|最终|后悔|庆幸|不后悔)/.test(s) && /(我|俺|本人)/.test(s)) || '';
    return { who, when, outcome: outcome.slice(0, 80) };
  }

  const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function highlight(text, spans) {
    const sorted = (Array.isArray(spans) ? spans : []).filter((s) =>
      s && Number.isInteger(s.start) && Number.isInteger(s.end) && s.start >= 0 && s.end > s.start && s.end <= text.length
    ).sort((a, b) => a.start - b.start || b.end - a.end);
    let out = '';
    let pos = 0;
    for (const sp of sorted) {
      if (sp.start < pos) continue; // 跳过重叠
      out += esc(text.slice(pos, sp.start));
      out += `<mark class="sig sig-${sp.kind === '+' ? 'pos' : 'neg'}" data-sig="${esc(String(sp.id))}">${esc(text.slice(sp.start, sp.end))}</mark>`;
      pos = sp.end;
    }
    return out + esc(text.slice(pos));
  }

  const api = { SIGNALS, BURST, burstiness, analyze, highlight, esc };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Signals = api;
})(typeof window !== 'undefined' ? window : globalThis);
