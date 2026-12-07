// All same-page requests share these four slots, including reading the body.
(function (root) {
  'use strict';
  const queue = [];
  let active = 0;

  function acquire(signal) {
    signal?.throwIfAborted();
    if (active < 4) { active++; return Promise.resolve(); }
    return new Promise((resolve, reject) => {
      function start() { signal?.removeEventListener('abort', abort); resolve(); }
      function abort() { queue.splice(queue.indexOf(start), 1); reject(signal.reason); }
      queue.push(start);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
  function release() {
    if (queue.length) queue.shift()();
    else active--;
  }
  function pause(ms, signal) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
      function abort() { clearTimeout(timer); reject(signal.reason); }
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
  function retryAfter(response) {
    const value = response?.headers.get('Retry-After');
    if (!value) return 0;
    const seconds = Number(value);
    return Math.max(0, Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now() || 0);
  }

  async function fetchWithRetry(url, opts = {}, policy = {}) {
    const { retries = 6, timeout = 30000, baseDelay = 400, onRetry, onBytes } = policy;
    const method = (opts.method || url.method || 'GET').toUpperCase();
    const safe = method === 'GET' || method === 'HEAD';
    const signal = opts.signal || url.signal;
    // Preserve a replayable body if the caller supplied a stream.
    if (typeof ReadableStream !== 'undefined' && opts.body instanceof ReadableStream) {
      url = new Request(url, opts);
      opts = {};
    }
    for (let n = 0; ; n++) {
      await acquire(signal);
      const ctrl = new AbortController();
      const abort = () => ctrl.abort(signal.reason);
      const timer = setTimeout(() => ctrl.abort(new DOMException('请求超时', 'TimeoutError')), timeout);
      let response;
      try {
        signal?.throwIfAborted();
        signal?.addEventListener('abort', abort, { once: true });
        const input = typeof Request !== 'undefined' && url instanceof Request ? url.clone() : url;
        response = await root.fetch(input, { ...opts, signal: ctrl.signal });
        let retry = safe && [502, 503, 504].includes(response.status);
        if (response.status === 429 && n < retries) retry = (await response.clone().text()).includes('EXCEED_RATELIMIT');
        if (!retry || n >= retries) {
          if (response.ok && response.body) {
            // Keep the native Response (url, headers, body) intact for the caller.
            const reader = response.clone().body.getReader();
            const total = Number(response.headers.get('Content-Length')) || 0;
            let loaded = 0;
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              loaded += value.byteLength;
              onBytes?.(loaded, total);
            }
          }
          return response;
        }
        if (onRetry) await onRetry(response.clone());
        void response.body?.cancel().catch(() => {});
      } catch (err) {
        if (signal?.aborted) throw signal.reason;
        if (!safe || n >= retries) throw ctrl.signal.aborted ? ctrl.signal.reason : err;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        release();
      }
      const delay = Math.min(6000, baseDelay * 2 ** n * (0.8 + Math.random() * 0.4));
      await pause(Math.max(delay, retryAfter(response)), signal);
    }
  }
  root.Net = { fetch: fetchWithRetry };
})(typeof window !== 'undefined' ? window : globalThis);

;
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

;
// K2 断言抽取：纯函数、无 I/O。UMD：浏览器 window.Claims，Node require。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Claims = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // ---- 常量（集中导出）----
  // 地名误匹配过滤：以虚词/动词开头或含“的”的片段（如“从大运片区”“来的通勤路”）
  const BAD_PLACE = /^[从在到去来的是了和与把被往向至于就也都还要会能每这那其现原]|的/;
  const WEIGHTS = { org: 1.0, place: 0.3, timeSpecific: 0.8, timeVague: 0.6, num: 0.8, event: 0.5 };
  const THEME_FACTOR = 0.3;      // 主题词降权系数
  const THEME_POOL_RATIO = 0.6;  // 召回池中出现比例 ≥ 此值视为主题词
  const CHECK_NORM = 2.5;        // checkability = min(1, Σw / CHECK_NORM)
  const MAX_CLAIMS = 3;
  const MAX_CLAIM_LEN = 120;
  const MAX_QUERY_LEN = 20;

  const FIRST_PERSON = /(我们|我|咱们|咱|本人|笔者|自己)/;
  const FIRST_PERSON_G = /(我们|我的|我|咱们|咱|本人|笔者)/g;
  const STOPWORDS = /(的|了|是|在|也|就|还|都|把|被|和|与|并|而|但|却|很|比较|非常|一个|这个|那个|然后|因为|所以|如果|可以|已经|一下|什么|怎么|怎样|吗|呢|吧|啊|呀|着|过|有|到|对|让|给|从|及|等)/g;

  const CITY = '北京|上海|广州|深圳|香港|澳门|杭州|成都|重庆|南京|武汉|西安|苏州|东莞|珠海|佛山|天津|长沙|郑州|厦门|惠州|中山|新加坡|东京|伦敦|纽约|福田|南山|罗湖|宝安|龙岗|龙华|前海|中环|九龙|新界|尖沙咀|铜锣湾|红磡|西九龙|落马洲|皇岗|罗湖口岸|深圳湾|蛇口|大湾区|内地|港澳台';
  const RE = {
    org: new RegExp('(?:汇丰|中银|恒生|渣打|东亚|招商|平安|工商|建设|农业|交通|中国银行|微众|众安|ZA|富途|盈透|嘉信|知乎|腾讯|阿里巴巴?|字节跳动|华为|百度|美团|京东|[\\u4e00-\\u9fa5A-Za-z]{2,10}(?:大学|学院|医院|银行|公司|集团|口岸|驾校|海关|边检站?|委员会|协会|研究院|研究所|中学|小学|学校|中心|事务处|局|部|厅|所|社|站|馆|院|店|行|校|办))', 'g'),
    place: new RegExp('(?:' + CITY + '|[\\u4e00-\\u9fa5]{2,4}(?:区|街道|镇|村|路|街|小区|地铁站|高铁站|广场))', 'g'),
    timeSpecific: /(?:(?:19|20)\d{2}\s*年(?:\d{1,2}\s*月)?(?:\d{1,2}\s*[日号])?|\d{1,2}\s*月(?:份)?(?:\d{1,2}\s*[日号])?|\d{1,2}\s*[日号]|\d+\s*(?:年|个月|周|天|小时|分钟)(?:前|后|之后|以后|内|多))/g,
    timeVague: /(?:去年|前年|今年|上个?月|上周|那年|当年|当时|那时|如今|目前|现在|大[一二三四](?![学家])|(?<!考)研[一二三](?![战究])|高[一二三](?![级])|初[一二三](?![级])|早上|晚上|凌晨|周[一二三四五六日末]|国庆|春节|暑假|寒假|毕业|第[一二三四五六七八九十]+[次回遍]|以前|后来)/g,
    num: /(\d[\d,]*(?:\.\d+)?)\s*(万元|万|千|百|元|块|港币|港元|人民币|美元|k|K|w|W|分钟|分|小时|个月|年|周|天|次|斤|公斤|kg|平米|平方米|平|%|倍|岁|篇|家|个|所|位|份|名|人|条|套|间|米|公里|km|秒|亿)/g,
    cnNum: /([一二两三四五六七八九十百]+)\s*(次|回|年|个月|天|周|遍|分钟|小时|两|斤|箱|套|间|位|个|家)/g,
    event: /(?:开户|办理|申请|通关|通勤|租房|退租|续租|搬家|搬回|入职|离职|裸辞|考研|二战|上岸|挂科|补考|考试|科目[一二三四]|科[二三四]|挂了|通过|获得|摘得|获奖|成立|发布|上线|落地|收官|签约|面试|录取|被拒|审核|转账|汇款|入金|出金|存款|取款|贷款|买房|卖房|投诉|骗|坑|押金|中介|合同|培训|报名|提交|参赛|路演|决赛)/g,
  };
  const PERSONAL_NOISE = /^(?:自己|本人)$/;

  // ---- 锚点扫描 ----
  // 返回 [{kind,text,w,start,end}]，同类内按位置去重；org 命中的片段不再算 place。
  function scanAnchors(sentence) {
    const s = String(sentence || '');
    const out = [];
    const push = (kind, m, w, extra) => {
      const text = m[0].trim();
      if (!text) return;
      out.push(Object.assign({ kind, text, w, start: m.index, end: m.index + m[0].length }, extra || {}));
    };
    for (const m of s.matchAll(RE.org)) {
      // 去掉前导虚词/动词污染：取最后一个“我/在/去/到/和/与/的/了”之后的部分
      const cut = Math.max(...['我', '在', '去', '到', '和', '与', '的', '了', '从', '是', '把', '被', '给'].map((c) => m[0].lastIndexOf(c)));
      const text = cut >= 0 ? m[0].slice(cut + 1) : m[0];
      if (text.length >= 2) out.push({ kind: 'org', text, w: WEIGHTS.org, start: m.index + (m[0].length - text.length), end: m.index + m[0].length });
    }
    const overlapsOrg = (st, en) => out.some((a) => a.kind === 'org' && st < a.end && en > a.start);
    for (const m of s.matchAll(RE.place)) {
      if (!overlapsOrg(m.index, m.index + m[0].length) && !BAD_PLACE.test(m[0])) push('place', m, WEIGHTS.place);
    }
    const timeSpans = [];
    for (const m of s.matchAll(RE.timeSpecific)) { push('time', m, WEIGHTS.timeSpecific); timeSpans.push([m.index, m.index + m[0].length]); }
    for (const m of s.matchAll(RE.timeVague)) {
      if (!timeSpans.some(([a, b]) => m.index < b && m.index + m[0].length > a)) push('time', m, WEIGHTS.timeVague);
    }
    for (const m of s.matchAll(RE.num)) {
      // 已被时间锚点覆盖的“N 年/个月/天”不重复算数字
      if (timeSpans.some(([a, b]) => m.index >= a && m.index < b)) continue;
      push('num', m, WEIGHTS.num, { v: m[1].replace(/,/g, ''), unit: m[2] });
    }
    for (const m of s.matchAll(RE.cnNum)) {
      if (timeSpans.some(([a, b]) => m.index >= a && m.index < b)) continue;
      push('num', m, WEIGHTS.num, { v: m[1], unit: m[2] });
    }
    for (const m of s.matchAll(RE.event)) push('event', m, WEIGHTS.event);
    return out;
  }

  const emptyAnchors = () => ({ time: [], place: [], org: [], num: [], event: [] });
  function groupAnchors(list) {
    const a = emptyAnchors();
    const seen = new Set();
    for (const x of list) {
      const key = x.kind + '|' + x.text;
      if (seen.has(key)) continue;
      seen.add(key);
      if (x.kind === 'num') a.num.push({ v: x.v, unit: x.unit });
      else a[x.kind].push(x.text);
    }
    return a;
  }
  /** 句子 → 锚点 {time,place,org,num:[{v,unit}],event} */
  function anchorsOf(sentence) { return groupAnchors(scanAnchors(sentence)); }
  const kindsOf = (anchors) => Object.keys(anchors).filter((k) => anchors[k].length);

  // ---- 主题词 ----
  function poolTexts(pool) {
    return (pool || []).map((p) => (typeof p === 'string' ? p : (p && (p.text || p.ContentText)) || ''));
  }
  /** 构造主题词判定函数：出现在 question 中，或在召回池 ≥60% 条目中出现 */
  function themeChecker(question, pool) {
    const q = String(question || '');
    const texts = poolTexts(pool).filter(Boolean);
    const cache = new Map();
    return (t) => {
      if (cache.has(t)) return cache.get(t);
      let r = q.includes(t) || (q.includes('深港') && (t === '深圳' || t === '香港'));
      if (!r && texts.length) r = texts.filter((x) => x.includes(t)).length / texts.length >= THEME_POOL_RATIO;
      cache.set(t, r);
      return r;
    };
  }

  // ---- 分句（保留原文下标）----
  function splitSentences(text) {
    const out = [];
    const re = /[^。！？!?；;\n]+[。！？!?；;]*/g;
    for (const m of text.matchAll(re)) {
      let start = m.index, end = m.index + m[0].length;
      while (start < end && /\s/.test(text[start])) start++;
      while (end > start && /\s/.test(text[end - 1])) end--;
      while (end - start >= 6) {
        let stop = end;
        if (stop - start > MAX_CLAIM_LEN) {
          const limit = start + MAX_CLAIM_LEN;
          const comma = text.lastIndexOf('，', limit - 1);
          stop = comma >= start + 20 ? comma + 1 : limit;
          if (/[\uD800-\uDBFF]/.test(text[stop - 1])) stop--;
        }
        out.push({ start, end: stop });
        start = stop;
        while (start < end && /\s/.test(text[start])) start++;
      }
    }
    return out;
  }

  /** 断言抽取：≤3 条，text === 原文.slice(start,end) */
  function extractClaims(text, opts) {
    text = String(text || '');
    const isTheme = themeChecker(opts && opts.question, opts && opts.pool);
    const cands = [];
    for (const { start, end } of splitSentences(text)) {
      const s = text.slice(start, end);
      const list = scanAnchors(s);
      if (!list.length) continue;
      const anchors = groupAnchors(list);
      const first = FIRST_PERSON.test(s);
      const kinds = kindsOf(anchors);
      let type = null;
      if (first && kinds.length >= 2) type = 'experience';
      else if (!first && anchors.org.length && (anchors.time.length || anchors.num.length)) type = 'fact';
      if (!type) continue;
      const seen = new Set();
      let sum = 0;
      const topicWords = [];
      for (const x of list) {
        const k = x.kind + '|' + x.text;
        if (seen.has(k)) continue;
        seen.add(k);
        const word = x.kind === 'num' ? x.v + x.unit : x.text;
        const topic = isTheme(x.text) || (word !== x.text && isTheme(word));
        if (topic) topicWords.push(word);
        sum += x.w * (topic ? THEME_FACTOR : 1);
      }
      cands.push({ text: s, start, end, type, anchors, topicWords, checkability: +Math.min(1, sum / CHECK_NORM).toFixed(3) });
    }
    cands.sort((a, b) => b.checkability - a.checkability || a.start - b.start);
    return cands.slice(0, MAX_CLAIMS).sort((a, b) => a.start - b.start)
      .map((c, i) => ({ id: 'c' + (i + 1), text: c.text, start: c.start, end: c.end, type: c.type, anchors: c.anchors, topicWords: c.topicWords, checkability: c.checkability }));
  }

  /** 检索词：去第一人称与虚词，org/place + event + 数字/时间，≤20 字 */
  function buildQueries(claim, question) {
    const a = claim.anchors || anchorsOf(claim.text);
    const q = String(question || '');
    const num = a.num.map((n) => n.v + n.unit);
    const clean = (arr) => [...new Set(arr)].map((t) => t.replace(FIRST_PERSON_G, '').replace(STOPWORDS, '')).filter((t) => t.length >= 1);
    const build = (groups) => {
      let out = '';
      for (const t of clean(groups.flat())) {
        const next = out ? out + ' ' + t : t;
        if (next.length > MAX_QUERY_LEN) { if (out) continue; else { out = t.slice(0, MAX_QUERY_LEN); continue; } }
        out = next;
      }
      return out;
    };
    // 非主题优先：问题里已有的词放到后面，保证检索词携带新信息
    const novel = (arr) => arr.filter((t) => !q.includes(t)).concat(arr.filter((t) => q.includes(t)));
    const core = [novel(a.org), novel(a.place), a.event, num, a.time];
    let zhihu = build(core);
    let global = build([novel(a.org), a.event, num, a.time.filter((t) => /\d{4}/.test(t)), novel(a.place)]);
    if (!zhihu) zhihu = claim.text.replace(FIRST_PERSON_G, '').replace(STOPWORDS, '').replace(/[，。！？、\s]/g, '').slice(0, MAX_QUERY_LEN);
    if (!global) global = zhihu;
    return { zhihu, global };
  }

  return { extractClaims, anchorsOf, scanAnchors, kindsOf, buildQueries, splitSentences, WEIGHTS, THEME_FACTOR, THEME_POOL_RATIO, CHECK_NORM, MAX_CLAIMS };
});

;
// K2 独立性判定：排除自引/同作者/转载，通稿聚簇。纯函数，UMD：window.Independence。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Independence = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const C = {
    SHINGLE_K: 5,
    REPRINT_JACCARD: 0.35,
    REPRINT_LCS: 40,
    CLUSTER_JACCARD: 0.30,
    CLUSTER_SHARED_NUMBERS: 3,
    LCS_MAX_LEN: 2500,         // LCS 输入截断，保证 O(n·m) 可控
    ANON: /^(匿名用户|知乎用户|已注销|用户|)$/,
  };

  const strip = (t) => String(t || '').replace(/[\s　，。！？、；：“”‘’"'（）()【】\[\]《》<>,.!?;:\-—_|·]/g, '');

  /** 5 字滑窗 shingle 集合（先去标点空白） */
  function shingles(text, k) {
    k = k || C.SHINGLE_K;
    const s = strip(text), set = new Set();
    if (s.length <= k) { if (s) set.add(s); return set; }
    for (let i = 0; i + k <= s.length; i++) set.add(s.slice(i, i + k));
    return set;
  }
  function jaccard(a, b) {
    if (typeof a === 'string') a = shingles(a);
    if (typeof b === 'string') b = shingles(b);
    if (!a.size || !b.size) return 0;
    let inter = 0;
    const [small, big] = a.size <= b.size ? [a, b] : [b, a];
    for (const x of small) if (big.has(x)) inter++;
    return inter / (a.size + b.size - inter);
  }
  /** 最长公共子串长度（去标点后；滚动数组 DP，O(n·m)） */
  function lcsLen(a, b) {
    a = strip(a).slice(0, C.LCS_MAX_LEN); b = strip(b).slice(0, C.LCS_MAX_LEN);
    if (!a || !b) return 0;
    let prev = new Uint16Array(b.length + 1), cur = new Uint16Array(b.length + 1), best = 0;
    for (let i = 1; i <= a.length; i++) {
      const ca = a.charCodeAt(i - 1);
      for (let j = 1; j <= b.length; j++) {
        if (ca === b.charCodeAt(j - 1)) { const v = prev[j - 1] + 1; cur[j] = v; if (v > best) best = v; } else cur[j] = 0;
      }
      [prev, cur] = [cur, prev];
    }
    return best;
  }
  /** 数字指纹：具体数字+首个单位字，如“450所”；排除年月日与个位数 */
  function numberFingerprint(text) {
    const set = new Set();
    for (const m of String(text || '').matchAll(/(\d[\d,]*(?:\.\d+)?)\s*([^\d\s，。,.、；;：:])?/g)) {
      const v = m[1].replace(/,/g, '');
      const unit = m[2] || '';
      if (/^[年月日号]/.test(unit)) continue;
      if (!unit && v.length < 3) continue;
      if (!/\./.test(v) && v.length < 2) continue;
      if (/^[a-zA-Z]/.test(unit)) continue;
      set.add(v + unit);
    }
    return [...set];
  }
  /** 标题归一化：去站点后缀、标点、空白 */
  function normalizeTitle(t) {
    return strip(String(t || '').replace(/\s*[-_|—–]\s*[^-_|—–]{1,16}$/, '').replace(/[-_|—–]\s*[^-_|—–]{1,16}$/, '')).toLowerCase();
  }

  const get = (it) => ({
    url: it.url || it.Url || '',
    id: String(it.id ?? it.ContentID ?? '').replace(/^[zg]:(?=-?\d+$)/, ''),
    title: it.title || it.Title || '',
    text: it.text || it.ContentText || '',
    author: String(it.author || it.AuthorName || '').trim(),
    host: String(it.host || hostOf(it.url || it.Url || '')).toLowerCase(),
    engine: it.engine || '',
  });
  function hostOf(u) { const m = /^https?:\/\/([^/?#]+)/i.exec(u || ''); return m ? m[1].toLowerCase() : ''; }
  const isAnon = (a) => C.ANON.test(a);

  function samePlatform(x, y) {
    const global = (s) => s.engine === 'global' || (!s.engine && s.host && !/(^|\.)zhihu\.com$/.test(s.host));
    return (!global(x) && !global(y)) || Boolean(x.host && x.host === y.host);
  }

  const sameItem = (x, y) => Boolean((x.url && x.url === y.url) || (x.id && x.id === y.id));
  const sameAuthor = (x, y) => !isAnon(x.author) && x.author === y.author && samePlatform(x, y);
  function sameFamily(x, y) {
    const family = accountFamily(x.author);
    return Boolean(family && family === accountFamily(y.author) && samePlatform(x, y));
  }

  /** 账号矩阵：同一机构的多个马甲常共享 2 字前缀（如“臻为小路/臻为Z君/臻为出行”）。匿名与“知乎用户xxx”除外。 */
  function accountFamily(author) {
    const a = String(author || '').trim();
    if (a.length < 3 || /^(知乎用户|匿名|用户|网友)/.test(a) || !/^[\u4e00-\u9fa5]{2}/.test(a)) return '';
    return a.slice(0, 2);
  }

  /** 过滤并聚簇。clusters 内为 candidates 的原始下标；kept 每项带 clusterId */
  function filterIndependent(target, candidates) {
    const T = get(target || {});
    const tSh = shingles(T.text);
    // 最长公共子串 ≥40 等价于共享至少一个完整的 40 字窗口。
    const longShingles = shingles(T.text, C.REPRINT_LCS);
    const sharesPassage = (text) => {
      const s = strip(text);
      for (let i = 0; i + C.REPRINT_LCS <= s.length; i++)
        if (longShingles.has(s.slice(i, i + C.REPRINT_LCS))) return true;
      return false;
    };
    const excluded = [], keptIdx = [];
    candidates = candidates || [];
    const info = candidates.map((c) => {
      const g = get(c);
      return Object.assign(g, { sh: shingles(g.text), nums: new Set(numberFingerprint(g.text)), nt: normalizeTitle(g.title) });
    });
    candidates.forEach((c, i) => {
      const x = info[i];
      let reason = null;
      if (sameItem(T, x)) reason = 'self';
      else if (sameAuthor(T, x)) reason = 'same_author';
      else if (sameFamily(T, x)) reason = 'same_upstream';
      else if (T.text && x.text && (jaccard(tSh, x.sh) >= C.REPRINT_JACCARD || sharesPassage(x.text))) reason = 'reprint';
      if (reason) excluded.push(Object.assign({}, c, { reason })); else keptIdx.push(i);
    });
    // 并查集聚簇
    const parent = new Map(keptIdx.map((i) => [i, i]));
    const find = (i) => { while (parent.get(i) !== i) { parent.set(i, parent.get(parent.get(i))); i = parent.get(i); } return i; };
    for (let a = 0; a < keptIdx.length; a++) for (let b = a + 1; b < keptIdx.length; b++) {
      const x = info[keptIdx[a]], y = info[keptIdx[b]];
      let shared = 0;
      for (const n of x.nums) if (y.nums.has(n)) shared++;
      if (jaccard(x.sh, y.sh) >= C.CLUSTER_JACCARD || (x.nt && x.nt === y.nt) || shared >= C.CLUSTER_SHARED_NUMBERS || sameFamily(x, y) || sameAuthor(x, y) || sameItem(x, y)) {
        parent.set(find(keptIdx[a]), find(keptIdx[b]));
      }
    }
    const groups = new Map();
    for (const i of keptIdx) { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); }
    const clusters = [...groups.values()];
    const cid = new Map();
    clusters.forEach((g, k) => g.forEach((i) => cid.set(i, k)));
    const kept = keptIdx.map((i) => Object.assign({}, candidates[i], { clusterId: cid.get(i) }));
    return { kept, excluded, clusters };
  }

  return { filterIndependent, accountFamily, shingles, jaccard, lcsLen, numberFingerprint, normalizeTitle, CONST: C };
});

;
// 印证：支持度 / 来源质量 / 冲突 / 经验区间 / Noisy-OR 聚合（纯函数，UMD → window.Corroborate）
(function (root) {
  const CONST = {
    anchorW: { org: 1.0, place: 0.3, time: 0.7, num: 0.8, event: 0.5 },
    topicDamp: 0.3,          // 主题词锚点降权
    supportThreshold: 0.6,     // sup ≥ 0.6 才算支持
    semGate: 0.35,           // 字面支持 ≥0.35 才允许端侧语义补强（语义不能凭空制造印证）
    semMid: 0.62, semSpan: 0.30,
    noisyOr: 0.6,
    authorityQ: { 1: 0.3, 2: 0.6, 3: 0.85, 4: 1.0 },
    marketingDamp: 0.5,
    conflictRatio: 0.5,      // 同单位数字差 >50%
    conflictScore: 0.8,
    corroboratedMin: 0.4, conflictMin: 0.3,
  };
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const MARKETING_IDS = new Set(['promo', 'contact', 'ad', 'price']);

  let defaultAnalyze = null;
  try { if (typeof require === 'function') defaultAnalyze = require('../public/signals.js').analyze; } catch (e) { /* 浏览器 */ }
  const getAnalyze = (a) => a || defaultAnalyze || (root.Signals && root.Signals.analyze) || null;

  const textOf = (s) => String((s && (s.text || s.snippet)) || '') || '';
  const splitSentences = (t) => String(t).split(/(?<=[。！？!?；;\n])/).map((x) => x.trim()).filter(Boolean);
  const numStr = (n) => (typeof n === 'string' ? n : n ? `${n.v}${n.unit || ''}` : '');

  // 展开 claim 锚点为 [{kind, v, w, topic, raw}]
  function anchorList(claim, topicWords, question) {
    const tw = new Set([...(claim?.topicWords || []), ...(topicWords || [])]);
    const out = [];
    const a = (claim && claim.anchors) || {};
    for (const kind of Object.keys(CONST.anchorW)) {
      for (const raw of a[kind] || []) {
        const v = kind === 'num' ? numStr(raw) : String(raw);
        if (!v) continue;
        // 泛化计数（“一个”“两次”“三套”）与模糊时间（“后来”“当时”）不是可核对的锚点
        if (kind === 'num' && raw && /^[一二两三四五六七八九十几\d]$/.test(String(raw.v)) && /^(个|次|套|家|名|件|位|天|年)$/.test(String(raw.unit || ''))) continue;
        if (kind === 'org' && /^(口岸|公司|集团|银行|大学|学院|医院|中心|学校)$/.test(v)) continue; // “口岸”“公司”这类裸后缀不是具体机构
        if (kind === 'time' && /^(后来|当时|那时|现在|今年|去年|之前|以前|最近|第一次|毕业)$/.test(v)) continue;
        const topic = tw.has(v) || Boolean(question && question.includes(v));
        out.push({ kind, v, raw, topic, w: CONST.anchorW[kind] * (topic ? CONST.topicDamp : 1) });
      }
    }
    return out;
  }
  // 数字命中：fact 型要求数值相差 ≤20%；experience 型只要出现同单位数字（经验因人而异，汇总为经验区间）
  // 统一解析千分位、区间和单位，避免“45 分”与“45 分钟”混用。
  const quantity = /(\d+(?:,\d{3})*(?:\.\d+)?)(?:\s*[-–—~到至]\s*(\d+(?:,\d{3})*(?:\.\d+)?))?\s*(万元|人民币|平方米|港币|港元|美元|分钟|小时|个月|公斤|平米|公里|kg|km|万|千|百|元|块|[kKwW]|分|年|周|天|次|斤|平|%|倍|岁|篇|家|个|所|位|份|名|人|条|套|间|米|秒|亿)/g;
  function valuesOf(t, unit) {
    const vals = [];
    for (const m of t.matchAll(quantity)) {
      if (m[3] !== unit) continue;
      vals.push(Number(m[1].replace(/,/g, '')));
      if (m[2]) vals.push(Number(m[2].replace(/,/g, '')));
    }
    return vals;
  }
  function hitNum(a, t, type) {
    if (!a.raw || a.raw.v == null || !a.raw.unit) return t.includes(a.v);
    const target = Number(a.raw.v);
    if (!Number.isFinite(target)) return t.includes(a.v);
    return valuesOf(t, a.raw.unit).some((v) => type !== 'fact' || Math.abs(v - target) <= 0.2 * Math.max(v, target));
  }
  const hit = (a, t, type) => (a.kind === 'num' ? hitNum(a, t, type) : t.includes(a.v));

  // 在来源中找最佳锚点窗口（命中句 ±1）
  function support(claim, source, opts) {
    const anchors = anchorList(claim, opts?.topicWords, opts?.question);
    const total = anchors.reduce((s, a) => s + a.w, 0);
    const none = { score: 0, label: 'unrelated', matched: [], window: '' };
    if (!anchors.length || !total) return none;
    const sents = splitSentences(textOf(source));
    let best = null;
    for (let i = 0; i < sents.length; i++) {
      const win = sents.slice(Math.max(0, i - 1), i + 2).join('');
      const m = anchors.filter((a) => hit(a, win, claim.type));
      const w = m.reduce((s, a) => s + a.w, 0);
      const valid = m.some((a) => (a.kind === 'org' || a.kind === 'place') && !a.topic)
        && m.some((a) => a.kind === 'event' || a.kind === 'time' || a.kind === 'num');
      if (!best || (valid && !best.valid) || (valid === best.valid && w > best.w)) best = { m, w, win, valid };
    }
    if (!best || !best.m.length) return none;
    if (!best.valid) return { ...none, matched: best.m.map((a) => ({ kind: a.kind, v: a.v })), window: best.win };
    const score = +Math.min(1, best.w / total).toFixed(3);
    return { score, label: score >= CONST.supportThreshold ? 'support' : 'unrelated', matched: best.m.map((a) => ({ kind: a.kind, v: a.v })), window: best.win };
  }

  // 来源质量：知乎 0.4+0.6·E/100；全网按 AuthorityLevel；营销/模板重 ×0.5
  function quality(source, analyze) {
    const an = getAnalyze(analyze);
    const res = an ? an(textOf(source)) : null;
    const E = source && source.E != null ? source.E : res ? res.score : 50;
    let q;
    if (source && source.engine === 'global') q = CONST.authorityQ[source.authority] != null ? CONST.authorityQ[source.authority] : 0.3;
    else q = 0.4 + 0.6 * clamp(E, 0, 100) / 100;
    if (res) {
      const mk = res.parts.filter((p) => MARKETING_IDS.has(p.id)).reduce((s, p) => s + p.contrib, 0);
      const tp = res.parts.filter((p) => p.id === 'template' || p.id === 'aiish').reduce((s, p) => s + p.contrib, 0);
      if (mk <= -1 || tp <= -3) q *= CONST.marketingDamp;
    }
    return +q.toFixed(3);
  }

  // 冲突（仅 fact）：org 与 event 都在窗口命中，但同单位数字差 >50% 或年份不符
  function conflict(claim, source) {
    const no = { conflict: false, score: 0, detail: '' };
    if (!claim || claim.type !== 'fact') return no;
    const a = claim.anchors || {};
    const sents = splitSentences(textOf(source));
    const orgs = (a.org || []).map(String), events = (a.event || []).map(String);
    if (!orgs.length || !events.length) return no;
    for (let i = 0; i < sents.length; i++) {
      const win = sents.slice(Math.max(0, i - 1), i + 2).join('');
      if (!orgs.some((o) => win.includes(o))) continue;
      if (!events.some((e) => win.includes(e))) continue;
      for (const n of a.num || []) {
        if (!n || typeof n !== 'object' || !n.unit) continue;
        const cv = parseFloat(String(n.v).replace(/,/g, ''));
        if (!Number.isFinite(cv)) continue;
        const vals = valuesOf(win, n.unit);
        if (vals.length && vals.every((v) => Math.abs(v - cv) / Math.max(v, cv) > CONST.conflictRatio))
          return { conflict: true, score: CONST.conflictScore, window: win, detail: `${orgs[0]}：断言 ${cv}${n.unit}，来源 ${vals.join('/')}${n.unit}` };
      }
      const cy = (a.time || []).map((t) => (String(t).match(/(?:19|20)\d{2}/) || [])[0]).filter(Boolean);
      const sy = [...win.matchAll(/(?<!\d)(?:19|20)\d{2}(?=\s*年)/g)].map((m) => m[0]);
      if (cy.length && sy.length && !sy.some((y) => cy.includes(y)))
        return { conflict: true, score: CONST.conflictScore, window: win, detail: `${orgs[0]}：断言 ${cy[0]} 年，来源 ${sy[0]} 年` };
    }
    return no;
  }

  // 经验区间：supports=[{window|text, ...}]；取与断言数字同单位的数值，汇总成区间
  function experienceRange(claim, supports) {
    const a = (claim && claim.anchors) || {};
    const units = [...new Set((a.num || []).map((n) => n && n.unit).filter(Boolean))];
    if (!units.length || !supports || !supports.length) return null;
    const ev = (a.event && a.event[0]) || '';
    for (const unit of units) {
      const vals = [], clusters = new Set();
      for (const [i, s] of supports.entries()) {
        const found = valuesOf(String(s.window || s.text || s.snippet || ''), unit);
        if (!found.length) continue;
        clusters.add(s.clusterId ?? i);
        for (const v of found) vals.push(v);
      }
      if (!vals.length) continue;
      const n = clusters.size;
      const min = Math.min(...vals), max = Math.max(...vals);
      const rng = min === max ? `${min}` : `${min}–${max}`;
      return { n, unit, min, max, text: `${n} 位独立过来人：${ev}${rng}${unit}` };
    }
    return null;
  }

  const noisyOr = (us) => 1 - us.reduce((p, u) => p * (1 - CONST.noisyOr * (Number.isFinite(u) ? clamp(u, 0, 1) : 0)), 1);

  // 汇总一条回答的印证结果
  function corroborate(answer, claims, candidates, opts) {
    opts = opts || {};
    const fi = opts.filterIndependent;
    const fr = fi ? fi(answer, candidates || []) : { kept: (candidates || []).map((c, i) => ({ ...c, clusterId: i })), excluded: [] };
    const kept = fr.kept || [];
    const excluded = (fr.excluded || []).map((e) => ({ url: e.url, title: e.title, reason: e.reason }));
    const topicWords = opts.topicWords || [];
    const sem = opts.sem;
    const qCache = new Map();
    const q = (s) => { if (!qCache.has(s)) qCache.set(s, quality(s, opts.analyze)); return qCache.get(s); };
    const clusters = new Set();

    const out = (claims || []).map((c) => {
      const byCluster = new Map(), lexByCluster = new Map(), conByCluster = new Map();
      const srcs = [], supports = [];
      for (const s of kept) {
        const sp = support(c, s, { topicWords, question: opts.question });
        let sup = sp.score;
        const sv = sem && sem.get ? sem.get(`${s.url}${c.id}`) : undefined;
        if (sp.score >= CONST.semGate && Number.isFinite(sv)) {
          const semN = clamp((sv - CONST.semMid) / CONST.semSpan, 0, 1);
          sup = Math.max(sp.score, 0.5 * sp.score + 0.5 * semN);
        }
        const cf = conflict(c, s);
        const k = s.clusterId != null ? s.clusterId : s.url;
        const qs = q(s);
        if (cf.conflict) {
          conByCluster.set(k, Math.max(conByCluster.get(k) || 0, cf.score * qs));
          srcs.push({ ...s, support: 0, quality: qs, clusterId: k, window: cf.window, matched: sp.matched, conflict: cf.detail });
          continue;
        }
        if (sup >= CONST.supportThreshold) {
          byCluster.set(k, Math.max(byCluster.get(k) || 0, sup * qs));
          if (sp.score >= CONST.supportThreshold) lexByCluster.set(k, Math.max(lexByCluster.get(k) || 0, sp.score * qs));
          clusters.add(k);
          srcs.push({ ...s, support: +sup.toFixed(3), sem: Number.isFinite(sv) ? sv : undefined, quality: qs, clusterId: k, window: sp.window, matched: sp.matched });
          supports.push({ window: sp.window, clusterId: k });
        }
      }
      const S = noisyOr([...byCluster.values()]);
      const Slex = noisyOr([...lexByCluster.values()]);
      const C = noisyOr([...conByCluster.values()]);
      const status = C >= CONST.conflictMin && C > S ? 'conflict' : S >= CONST.corroboratedMin ? 'corroborated' : 'unverified';
      const r = { claimId: c.id, status, S: +S.toFixed(3), Slex: +Slex.toFixed(3), C: +C.toFixed(3), sources: srcs };
      if (c.type === 'experience') { const range = experienceRange(c, supports); if (range) r.range = range; }
      return r;
    });

    const agg = (arr) => (arr.length ? 0.7 * Math.max(...arr) + 0.3 * (arr.reduce((a, b) => a + b, 0) / arr.length) : 0);
    const corr = agg(out.map((x) => x.S));
    const corrLexical = agg(out.map((x) => x.Slex));
    const contra = out.length ? Math.max(...out.map((x) => x.C)) : 0;
    const copy = excluded.some((e) => e.reason === 'reprint') ? 1 : 0;
    return {
      answerId: answer && (answer.id || answer.url),
      claims: out.map(({ Slex, ...r }) => r),
      independentCount: clusters.size,
      excluded,
      corr: +corr.toFixed(3), corrLexical: +corrLexical.toFixed(3), contra: +contra.toFixed(3), copy,
      calls: 0, cached: false,
    };
  }

  const api = { CONST, support, quality, conflict, experienceRange, corroborate, noisyOr };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Corroborate = api;
})(typeof window !== 'undefined' ? window : globalThis);

;
// 总分与排序（纯函数，UMD → window.Score）。所有常量集中在 CONST，原理页直接展示。
(function (root) {
  const CONST = {
    wCorr: 15,          // Corr 加分系数
    wContra: 12,        // Contra 扣分系数
    wCopy: 10,          // 抄袭/转载扣分
    llmMax: 5,          // L ∈ [−5, +5]
    modelPtsMax: 20,    // |modelPts| 上限
    rankTotal: 0.7,     // R = 0.7·T + 30·rel
    rankRel: 30,
    badge: { knowledgeT: 75, knowledgeN: 2, knowledgeContra: 0.3, doubtContra: 0.5 },
    human: { minVoters: 3, wSolid: 2, wLogic: 1, wAgree: 1, wFake: -2, wFallacy: -1, wOppose: -1 },
    noisyOr: 0.6,       // 一个强来源≈0.6
    semMid: 0.62, semSpan: 0.30, supportThreshold: 0.6,
  };

  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const r2 = (x) => Math.round(x * 100) / 100;
  const num = (x) => (Number.isFinite(+x) ? +x : 0);

  // 真人分：H = 2·证据扎实 + 逻辑缜密 + 认同 − 2·证据不实 − 逻辑谬误 − 反对；人数<3 → pending
  function humanScore(agg) {
    const a = agg || {};
    const h = CONST.human;
    const solid = num(a.solid), logic = num(a.logic), agree = num(a.agree), fake = num(a.fake), fallacy = num(a.fallacy), oppose = num(a.oppose);
    const n = a.n != null ? num(a.n) : a.voters != null ? num(a.voters) : solid + logic + agree + fake + fallacy + oppose;
    if (n < h.minVoters) return { status: 'pending', label: '待更多评价', n, score: null };
    const score = h.wSolid * solid + h.wLogic * logic + h.wAgree * agree + h.wFake * fake + h.wFallacy * fallacy + h.wOppose * oppose;
    return { status: 'ok', n, score };
  }

  const rankKey = (total, rel) => CONST.rankTotal * num(total) + CONST.rankRel * num(rel);

  function topReasons(parts) {
    const ps = (parts || []).filter((p) => p && p.contrib).slice().sort((a, b) => Math.abs(b.contrib) - Math.abs(a.contrib)).slice(0, 3);
    return ps.map((p) => `${p.label}${p.contrib > 0 ? '+' : ''}${p.contrib}`).join('；');
  }

  function finalScore(o) {
    o = o || {};
    const E = clamp(num(o.E), 0, 100), corr = clamp(num(o.corr), 0, 1), corrLex = clamp(num(o.corrLexical != null ? o.corrLexical : o.corr), 0, 1);
    const contra = clamp(num(o.contra), 0, 1), copy = num(o.copy) === 1 ? 1 : 0;
    const L = clamp(num(o.llm && typeof o.llm === 'object' ? o.llm.L : o.llm), -CONST.llmMax, CONST.llmMax);
    const n = num(o.n);
    const parts = [
      { id: 'E', label: '亲历信号', pts: r2(E), max: 100, reason: topReasons(o.parts) || '规则信号', evidence: [] },
      { id: 'corr', label: '独立印证', pts: r2(CONST.wCorr * corr), max: CONST.wCorr, reason: `Corr=${r2(corr)}${n ? `，${n} 个独立来源` : ''}`, evidence: [] },
      { id: 'contra', label: '冲突扣分', pts: r2(-CONST.wContra * contra), max: 0, reason: `Contra=${r2(contra)}`, evidence: [] },
      { id: 'copy', label: '抄袭/转载', pts: r2(-CONST.wCopy * copy), max: 0, reason: copy ? '与他人内容高度重合' : '未发现', evidence: [] },
      { id: 'llm', label: '类型化判断 L', pts: r2(L), max: CONST.llmMax, reason: L ? `System-One 校正 ${L}` : '未启用/中性', evidence: [] },
    ];
    // 所有展示项精确到 0.01 分，先以整数相加，再计算截断项。
    const cents = parts.reduce((sum, p) => sum + Math.round(p.pts * 100), 0);
    const totalCents = clamp(cents, 0, 10000);
    const total = totalCents / 100;
    if (totalCents !== cents) parts.push({ id: 'clamp', label: '截断到 0–100', pts: (totalCents - cents) / 100, max: 0, reason: '总分限定在 0–100', evidence: [] });
    const modelPts = r2(clamp(CONST.wCorr * (corr - corrLex) + L, -CONST.modelPtsMax, CONST.modelPtsMax));

    const b = CONST.badge, badges = [];
    if (n >= 1) badges.push({ id: 'corroborated', label: `被 ${n} 个独立来源印证` });
    const hs = o.human || {};
    const humanOk = num(hs.fake) <= num(hs.solid);
    if (total >= b.knowledgeT && n >= b.knowledgeN && contra < b.knowledgeContra && !copy && humanOk) badges.push({ id: 'knowledge', label: '真知识' });
    if (contra >= b.doubtContra) badges.push({ id: 'doubt', label: '存疑' });
    return { total, parts, modelPts, badges };
  }

  const api = { CONST, finalScore, rankKey, humanScore, clamp };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Score = api;
})(typeof window !== 'undefined' ? window : globalThis);

;
// bge-small-zh and ORT run in the page. Only same-origin static assets are fetched.
(function (root) {
  'use strict';
  const MODEL = 'Xenova/bge-small-zh-v1.5';
  const MODEL_DIR = 'models/' + MODEL + '/';
  const ORT = 'vendor/ort-wasm-simd-threaded.jsep';
  const CACHE = 'kanshan-model-v1';
  const base = new URL('./', document.baseURI);
  const url = path => new URL(path, base).href;
  const memory = new Map();
  const vectors = new Map();
  const inferences = new Set();
  const importFailures = new Map();
  let state = new URLSearchParams(location.search).get('embed') === '0' ? 'off' : 'idle';
  let progress = { loaded: 0, total: 0 };
  let lastError = null, ortFailure = null;
  let extractor = null, current = null, cleaning = null;

  function problem(code, message, detail = '') {
    return Object.assign(new Error(message), { code, detail: String(detail) });
  }
  function publish() { root.dispatchEvent(new Event('embedchange')); }
  function describe(e) { return { code: e.code, message: e.message, detail: e.detail || '' }; }
  function check(run) { run.controller.signal.throwIfAborted(); }
  function heartbeat(run) {
    check(run);
    clearTimeout(run.timer);
    run.timer = setTimeout(() => {
      const e = problem('STALLED', '连续 30 秒没有加载进展，请检查网络后重新加载。');
      run.controller.abort(e);
      state = 'error'; lastError = describe(e); publish();
    }, 30000);
  }
  function count(run, path, loaded, total) {
    heartbeat(run);
    const old = run.sizes.get(path) || { loaded: 0, total: 0 };
    const next = { loaded: Math.max(old.loaded, loaded), total: Math.max(old.total, loaded, total) };
    progress = { loaded: progress.loaded + next.loaded - old.loaded, total: progress.total + next.total - old.total };
    run.sizes.set(path, next);
    publish();
  }
  function storageIssue(run, e) {
    run.disk = null;
    run.warning = describe(problem('NO_STORAGE', '浏览器限制了本地缓存，本次模型保存在内存中。', e.message));
    if (!run.controller.signal.aborted) { lastError = run.warning; publish(); }
  }

  // Pace this background queue at just under four starts/second. API traffic
  // keeps its own Net slots, even while a part is backing off or downloading.
  function request(run, path, onBytes, cacheMode = 'no-store') {
    const job = run.queue.then(async () => {
      check(run);
      const wait = run.nextStart - performance.now();
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
      check(run);
      run.nextStart = performance.now() + 270;
      const r = await root.Net.fetch(url(path), { signal: run.controller.signal, cache: cacheMode }, {
        onBytes: (n, total) => { heartbeat(run); onBytes?.(n, total); },
      });
      if (r.status === 406) throw problem('HTTP_406', '网关拒绝了这个文件，请重新加载。', path);
      if (r.status === 429) throw problem('HTTP_429', '网关请求过于频繁，请稍后重新加载。', path);
      return r;
    });
    run.queue = job.then(() => {}, () => {});
    return job;
  }
  async function readManifest(run) {
    const r = await request(run, 'chunks.json');
    if (r.status === 404) return {};
    if (!r.ok) throw problem('TIMEOUT', '分片清单暂时无法下载。', 'HTTP ' + r.status);
    let manifest;
    try { manifest = await r.json(); } catch { /* invalid manifest */ }
    if (manifest?.v !== 1 || !manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files))
      throw problem('INTEGRITY', '分片清单损坏，请刷新后重试。');
    for (const [path, f] of Object.entries(manifest.files)) {
      if (!Number.isSafeInteger(f?.size) || f.size <= 0 || !Number.isSafeInteger(f.parts) ||
          f.parts !== Math.ceil(f.size / 921600) || !/^[0-9a-f]{64}$/.test(f.sha256))
        throw problem('INTEGRITY', '分片清单中的文件信息有误。', path);
      if (path === ORT + '.wasm' || path.startsWith(MODEL_DIR)) count(run, path, 0, f.size);
    }
    return manifest.files;
  }
  function response(blob, hash) {
    const headers = { 'Content-Length': String(blob.size), 'Content-Type': blob.type || 'application/octet-stream' };
    if (hash) headers['X-Kanshan-SHA256'] = hash;
    return new Response(blob, { headers });
  }
  async function readFile(run, path) {
    check(run);
    const entry = run.manifest[path];
    const key = url(path);
    let hit = memory.get(key);
    if (run.disk) {
      try { hit = await run.disk.match(key) || hit; } catch (e) { storageIssue(run, e); }
    }
    if (hit && (!entry || (+hit.headers.get('Content-Length') === entry.size && hit.headers.get('X-Kanshan-SHA256') === entry.sha256))) {
      const blob = await hit.clone().blob();
      count(run, path, blob.size, blob.size);
      return blob;
    }

    let blob;
    if (entry) {
      const bytes = new Uint8Array(entry.size);
      let offset = 0;
      for (let i = 0; i < entry.parts; i++) {
        const part = path + '.' + String(i).padStart(3, '0') + '?v=' + entry.sha256;
        const r = await request(run, part);
        if (!r.ok) throw problem('INTEGRITY', '模型分片缺失，请稍后重新加载。', part + ' HTTP ' + r.status);
        const data = new Uint8Array(await r.arrayBuffer());
        if (data.length !== Math.min(921600, entry.size - offset)) throw problem('INTEGRITY', '模型分片长度校验失败。', part);
        bytes.set(data, offset);
        offset += data.length;
        count(run, path, offset, entry.size);
      }
      if (!root.crypto?.subtle) throw problem('INTEGRITY', '浏览器无法校验模型文件，请使用 HTTPS 打开。');
      const digest = new Uint8Array(await root.crypto.subtle.digest('SHA-256', bytes));
      const hex = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
      if (offset !== entry.size || hex !== entry.sha256) throw problem('INTEGRITY', '模型文件校验失败，请重新加载。', path);
      blob = new Blob([bytes]);
    } else {
      const r = await request(run, path, (n, size) => count(run, path, n, size));
      if (r.status === 404) return null;
      if (!r.ok) throw problem('TIMEOUT', '模型文件暂时无法下载。', path + ' HTTP ' + r.status);
      blob = await r.blob();
    }
    count(run, path, blob.size, blob.size);
    const result = response(blob, entry?.sha256);
    if (run.disk) {
      try { await run.disk.put(key, result.clone()); } catch (e) { storageIssue(run, e); }
    }
    check(run);
    if (!run.disk) memory.set(key, result);
    root.dispatchEvent(new Event('embedcachechange'));
    return blob;
  }
  function file(run, path) {
    // Transformers may ask for config.json more than once in the same load.
    if (!run.files.has(path)) run.files.set(path, readFile(run, path));
    return run.files.get(path);
  }
  async function moduleAt(run, path) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const n = importFailures.get(path) || 0;
      const ref = path + (n ? '?r=' + n : '');
      const r = await request(run, ref, null, 'force-cache');
      if (!r.ok) throw problem('IMPORT_FAILED', '浏览器无法取得模型运行组件。', ref + ' HTTP ' + r.status);
      try { return { module: await import(url(ref)), href: url(ref) }; }
      catch (e) {
        importFailures.set(path, n + 1);
        if (attempt === 3) throw problem('IMPORT_FAILED', '浏览器无法载入模型运行组件。', e.message);
        await new Promise(resolve => setTimeout(resolve, 400 * 2 ** attempt + Math.random() * 150));
      }
    }
  }
  async function init(run) {
    heartbeat(run);
    if (typeof WebAssembly === 'undefined') throw problem('NO_WASM', '此浏览器不支持 WebAssembly，当前使用字面搜索。');
    try { run.disk = await root.caches.open(CACHE); } catch (e) { storageIssue(run, e); }
    run.manifest = await readManifest(run);
    const { module: { env, pipeline } } = await moduleAt(run, 'vendor/transformers.min.js');
    const glue = await moduleAt(run, ORT + '.mjs');
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.localModelPath = url('models/');
    env.useBrowserCache = false;
    env.useCustomCache = true;
    env.customCache = {
      async match(key) {
        const href = new URL(typeof key === 'string' ? key : key.url, base).href;
        if (!href.startsWith(url('models/'))) return undefined;
        const path = new URL(href).pathname.slice(base.pathname.length);
        // transformers.js suppresses match() exceptions and tries a raw fetch.
        // A miss response keeps it from requesting a removed, unchunked file.
        try {
          const blob = await file(run, path);
          if (blob) return response(blob);
          run.missing = path;
        } catch (e) { run.assetError ||= e; }
        return new Response(null, { status: 404 });
      },
      async put() { /* readFile persists validated local assets before returning them. */ },
    };
    const wasm = env.backends.onnx.wasm;
    wasm.numThreads = 1;
    wasm.wasmPaths = glue.href === url(ORT + '.mjs') ? url('vendor/') : { mjs: glue.href };
    const binary = await file(run, ORT + '.wasm');
    if (!binary) throw problem('NO_WASM', '缺少端侧模型的 WebAssembly 运行文件。');
    // Finish large transfers before entering the one-shot ORT initialization.
    if (!await file(run, MODEL_DIR + 'onnx/model_quantized.onnx')) throw problem('INTEGRITY', '缺少端侧模型权重文件。');
    wasm.wasmBinary = new Uint8Array(await binary.arrayBuffer());
    heartbeat(run);
    let result;
    try { result = await pipeline('feature-extraction', MODEL, { dtype: 'q8', device: 'wasm', local_files_only: true }); }
    catch (e) {
      // Backend initialization failure poisons this module instance. Keep that
      // fact even if reset() cancelled the load while ORT was initializing.
      const backendError = /no available backend|initializeWebAssembly|initWasm|WebAssembly.instantiate|backend.*init/i.test(e.message);
      if (!backendError) {
        check(run);
        if (run.assetError) throw run.assetError;
        if (run.missing || e instanceof SyntaxError) {
          throw problem('INTEGRITY', '模型数据缺失或无法解析，请删除本地数据后重新加载。', run.missing || e.message);
        }
      }
      ortFailure = problem('ORT_INIT', '模型运行引擎初始化失败，请刷新页面后重试。', e.message);
      throw ortFailure;
    } finally { wasm.wasmBinary = undefined; }
    if (run.controller.signal.aborted) { await result.dispose(); check(run); }
    extractor = result;
  }
  async function disposeModel(model) {
    await Promise.allSettled([...inferences]);
    vectors.clear();
    if (model) await model.dispose();
  }
  function load(onProgress, force = false) {
    if (cleaning) return cleaning.then(() => load(onProgress, force));
    if (state === 'off') return Promise.resolve(false);
    if (ortFailure) { lastError = describe(ortFailure); state = 'error'; publish(); return Promise.resolve(false); }
    if (current) {
      if (force && current.controller.signal.aborted) return current.job.then(() => load(onProgress, true));
      return current.job;
    }
    if (extractor && !force) return Promise.resolve(true);
    const previous = extractor;
    extractor = null;
    progress = { loaded: 0, total: 0 }; lastError = null; state = 'loading';
    const run = { controller: new AbortController(), sizes: new Map(), files: new Map(), queue: Promise.resolve(), nextStart: 0 };
    current = run;
    function report() { onProgress(Math.min(99, Math.round(100 * progress.loaded / (progress.total || 1)))); }
    if (typeof onProgress === 'function') root.addEventListener('embedchange', report);
    run.job = (async () => {
      try {
        if (previous) await disposeModel(previous);
        await init(run);
        check(run);
        state = 'ready'; lastError = run.warning || null;
        return true;
      } catch (err) {
        const e = run.controller.signal.reason || err;
        run.controller.abort(e);
        if (e.name !== 'AbortError') {
          state = 'error';
          lastError = describe(typeof e.code === 'string' ? e : problem('TIMEOUT', '模型下载中断或超时，请检查网络后重新加载。', e.message));
        }
        return false;
      } finally {
        clearTimeout(run.timer);
        await Promise.allSettled(run.files.values());
        if (typeof onProgress === 'function') root.removeEventListener('embedchange', report);
        if (state === 'ready' && typeof onProgress === 'function') onProgress(100);
        run.files.clear();
        current = null;
        publish();
      }
    })();
    publish();
    return run.job;
  }
  async function cachedBytes() {
    const sizes = new Map(Array.from(memory, ([key, value]) => [key, +value.headers.get('Content-Length')]));
    try {
      if (await root.caches.has(CACHE)) {
        const disk = await root.caches.open(CACHE);
        for (const key of await disk.keys()) {
          const value = await disk.match(key);
          if (value) sizes.set(key.url, +value.headers.get('Content-Length'));
        }
      }
    } catch { /* Private iframe: memory-only cache. */ }
    return Array.from(sizes.values()).reduce((sum, n) => sum + n, 0);
  }
  function reset() {
    if (cleaning) return cleaning;
    cleaning = (async () => {
      const run = current;
      if (run) {
        run.controller.abort();
        await run.job;
        await run.queue;
      }
      const previous = extractor;
      extractor = null;
      try { await disposeModel(previous); } catch { /* Cache deletion is independent of ORT disposal. */ }
      memory.clear();
      let storageError;
      for (const name of [CACHE, 'transformers-cache']) {
        try { await root.caches?.delete(name); } catch (e) { storageError = e; }
      }
      lastError = storageError ? describe(problem('NO_STORAGE', '浏览器限制了缓存访问，本页内存数据已清除。', storageError.message)) : null;
      progress = { loaded: 0, total: 0 };
      if (state !== 'off') state = 'idle';
    })().finally(() => { cleaning = null; publish(); });
    return cleaning;
  }
  function vec(texts) {
    const model = extractor;
    if (!model || cleaning) return Promise.reject(new Error('Embed not loaded'));
    const job = (async () => {
      const todo = [...new Set(texts.filter(t => !vectors.has(t)))];
      for (let i = 0; i < todo.length; i += 16) {
        const batch = todo.slice(i, i + 16);
        const out = await model(batch, { pooling: 'cls', normalize: true });
        const dim = out.dims[out.dims.length - 1];
        batch.forEach((t, j) => vectors.set(t, out.data.slice(j * dim, (j + 1) * dim)));
      }
      return texts.map(t => vectors.get(t));
    })();
    inferences.add(job);
    return job.finally(() => inferences.delete(job));
  }
  function cos(a, b) { // 向量已归一化
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
  }

  async function simMatrix(as, bs) {
    const va = await vec(as), vb = await vec(bs);
    return va.map((x) => vb.map((y) => cos(x, y)));
  }

  root.Embed = {
    load, reload: () => load(undefined, true), reset, cachedBytes, ready: () => state === 'ready' && !!extractor && !cleaning, vec, cos, simMatrix, MODEL,
    get state() { return state; }, get progress() { return { ...progress }; }, get lastError() { return lastError; },
  };
})(window);

;
/* 刘看山 · 参数化 WebGL 网格。坐标以三视图标定，+Y 向上，+Z 为鼻尖。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Kanshan3D = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STATES = ['idle', 'sniff', 'run', 'land'];
  // profile rows: height, half width, back depth, base front depth, snout extension.
  // Model and lens are also read by the offline multi-view fitting tool.
  const FIT = {
    "profile": [
      [52,0,0,0,0],
      [53,20.093,27.337,25.63,0],
      [56,31.227,40.019,39.11,0],
      [61,39.774,49.784,48.403,0],
      [68,46.87,57.438,56.089,0],
      [79,54.844,62.538,59.976,0],
      [93,62.486,64.71,60.36,0],
      [107,65.318,64.022,58.147,0],
      [126,66.08,59.734,53.851,0],
      [146,65.815,56.874,46.656,0],
      [155,65.057,56.061,45.882,1],
      [161,63.861,56.078,46.351,4],
      [167,62.35,56.408,47.253,12],
      [175,59.797,56.925,49.304,28],
      [181,58.205,57.233,49.673,42],
      [188,56.714,57.711,49.924,51],
      [196,55.099,58.02,49.927,57],
      [205,54.065,57.724,49.699,61],
      [213,53.441,56.637,49.184,62],
      [219,52.824,54.193,47.423,62],
      [224,51.636,50.617,45.519,57],
      [227,49.304,47.195,41.528,50],
      [229,46.406,42.887,38.514,31],
      [231,41.497,37.561,33.485,7],
      [232,33.54,30.97,26.183,1],
      [232.5,23.648,22.564,16.751,0],
      [233,13.804,13.027,9.419,0],
      [233.3,0,0,0,0],
    ],
    "earX": 39.6,
    "earZ": -10.72454,
    "earWidth": 16.8152,
    "earDepth": 17.82912,
    "earHeight": 34.5602,
    "snoutPower": 4.5,
    "snoutLength": 1.21628,
    "nosePlane": 90.724,
    "noseTilt": 0.0661,
    "noseWidth": 27.9,
    "noseHeight": 28.778,
    "noseY": 197.728,
    "noseDepth": 31.74,
    "headTilt": -0.038,
    "crownY": -4.33312,
    "earSplay": 3.6624,
    "farEarDrop": 2.136,
    "bellyLift": 1.806,
    "palmSpread": 1.62,
    "farStep": 2.044,
    "farArmForward": 13.2352,
    "farArmDrop": 4.176,
    "armUpperReach": 9.344,
    "wristTurn": 0.28385,
    "thumbReach": 8,
    "shinLean": 3.60568,
    "earFarZ": 7.6,
    "earFarScale": 0.60901,
    "tailX": -38.84,
    "eyeAngle": 0.945,
    "eyeY": 196.16,
    "eyeWidth": 6.45,
    "eyeHeight": 7.139,
    "legSpace": 28,
    "legHeight": 0.92206,
    "legZ": -2.84,
    "legWidth": 9.32136,
    "toeAngle": 0.7418,
    "shoeLength": 1.0104,
    "armSpace": 58.74836,
    "armZ": -1.608,
    "armY": 146,
    "armLength": 1.0395,
    "armSpread": 1.085,
    "armWidth": 1.0406,
    "tailZ": -65,
    "tailY": 89.27546,
    "tailRadius": 20.5,
    "yaw": 0.7,
    "pitch": 0.07076,
    "fov": 0.13,
    "zoom": 0.99,
    "tx": 4,
    "ty": -25,
  };
  const TAU = Math.PI * 2;
  function unit(a) {
    const length = Math.hypot(...a) || 1;
    return a.map(x => x / length);
  }
  function smooth(a, b, v) {
    const u = Math.max(0, Math.min(1, (v - a) / (b - a)));
    return u * u * (3 - 2 * u);
  }

  function buildMesh(p) {
    const vertices = [], indices = [], parts = [];
    function triangle(a, b, c) { indices.push(a, b, c); }
    // Weld the azimuth seam and each pole before averaging adjacent triangle normals.
    function surface(rows, sides, point, omit) {
      const rings = [];
      for (let i = 0; i <= rows; i++) {
        const ring = [], count = i === 0 || i === rows ? 1 : sides;
        for (let j = 0; j < count; j++) {
          ring.push(vertices.length / 6);
          vertices.push(...point(i, TAU * j / sides), 0, 0, 0);
        }
        rings.push(ring);
      }
      for (let i = 0; i < rows; i++) {
        const a = rings[i], b = rings[i+1];
        for (let j = 0; j < sides; j++) {
          if (omit && omit(i,j)) continue;
          const k = (j+1) % sides;
          if (a.length > 1) triangle(a[j], a[k], b[j % b.length]);
          if (b.length > 1) triangle(a[k % a.length], b[k], b[j]);
        }
      }
      return rings;
    }
    function part(name, material, pivot, make) {
      const start = indices.length;
      make();
      parts.push({name, material, pivot, start, count: indices.length - start});
    }
    function ball(rows, sides, transform) {
      surface(rows, sides, (i, a) => {
        const h = Math.PI * i / rows, r = Math.sin(h);
        return transform(r * Math.sin(a), -Math.cos(h), r * Math.cos(a));
      });
    }
    function bodyPoint(row, a) {
      const [height, width, back, front, extra] = row;
      const ca = Math.cos(a), x = width * Math.sin(a);
      const z = ca * (ca < 0 ? back : front) + extra * p.snoutLength * Math.pow(Math.max(0, ca), p.snoutPower);
      const dx = (Math.abs(x) - p.earX) / (p.earWidth*(x>0?p.earFarScale:1)), dz = (z - p.earZ - (x>0?p.earFarZ:0)) / p.earDepth;
      const ear = Math.exp(-0.75 * (dx*dx + dz*dz)) * smooth(185, 232, height);
      const tip = x<0 ? -p.earSplay*ear*ear : 0;
      const rise = p.bellyLift*(1-smooth(52,78,height));
      return [x+tip, height + rise + (p.earHeight-(x>0?p.farEarDrop:0))*ear +
        (p.crownY + x*p.headTilt)*smooth(175,231,height), z];
    }
    part('body', 0, [0,0,0], () => {
      // Replace the front patch with a loft into the elliptical nose. Sharing its
      // entire boundary gives the brow, cheeks and underside one smooth skin.
      const sides = 48, flank = 6, lower = 10, upper = 22;
      const rings = surface(p.profile.length-1, sides, (i,a) => bodyPoint(p.profile[i],a),
        (i,j) => i>=lower && i<upper && (j<flank || j>=sides-flank));
      const edge = [], tangents = [];
      const index = (i,j) => rings[i][(j+sides)%sides];
      function edgePoint(i,j,di,dj) {
        const id=index(i,j), outer=index(i+di,j+dj);
        edge.push(id);
        tangents.push(unit([0,1,2].map(k=>vertices[id*6+k]-vertices[outer*6+k])));
      }
      for (let j=-flank; j<flank; j++) edgePoint(lower,j,-1,j===-flank?-1:0);
      for (let i=lower; i<upper; i++) edgePoint(i,flank,i===lower?-1:0,1);
      for (let j=flank; j> -flank; j--) edgePoint(upper,j,1,j===flank?1:0);
      for (let i=upper; i>lower; i--) edgePoint(i,-flank,i===upper?1:0,-1);
      const boundary = edge.map((id,j) => {
        const [x,y,z] = vertices.slice(6*id,6*id+3);
        const a = Math.atan2((y-p.noseY)/p.noseHeight,x/p.noseWidth);
        return {x,y,z,c:Math.cos(a),s:Math.sin(a),direction:tangents[j]};
      });
      let prev=edge;
      function band(points) {
        const next=points.map(pos => {const id=vertices.length/6; vertices.push(...pos,0,0,0); return id;});
        for (let j=0;j<prev.length;j++) {
          const k=(j+1)%prev.length;
          triangle(prev[j],prev[k],next[j % next.length]);
          if (next.length>1) triangle(prev[k],next[k],next[j]);
        }
        prev=next;
      }
      for (let k=1;k<=5;k++) {
        const t=k/5, blend=t*t*(3-2*t);
        band(boundary.map(({x,y,z,c,s,direction}) => {
          const rimX=p.noseWidth*c, rimY=p.noseY+p.noseHeight*s, rimZ=p.nosePlane+p.noseTilt*(rimY-201);
          const tangent=t*(1-t)*(1-t)*Math.hypot(rimX-x,rimY-y,rimZ-z)*0.95;
          return [x+(rimX-x)*blend+direction[0]*tangent,
            y+(rimY-y)*blend+direction[1]*tangent,
            z+(rimZ-z)*blend+direction[2]*tangent-t*t*(1-t)*(rimZ-z)];
        }));
      }
      for (let k=1;k<8;k++) {
        const a=Math.PI*k/16, r=Math.cos(a);
        band(boundary.map(({c,s}) => {
          const y=p.noseY+p.noseHeight*s*r;
          return [p.noseWidth*c*r,y,p.nosePlane+p.noseTilt*(y-201)+p.noseDepth*Math.sin(a)];
        }));
      }
      band([[0,p.noseY,p.nosePlane+p.noseTilt*(p.noseY-201)+p.noseDepth]]);
      // Relax the cheek/brow join across its shared edges. Inverse edge lengths
      // prevent the closely spaced crown rings from pulling the long cheek arcs.
      const neighbours=new Map();
      function connect(a,b) {
        if (!neighbours.has(a)) neighbours.set(a,new Set());
        neighbours.get(a).add(b);
      }
      for (let i=0;i<indices.length;i+=3) {
        const a=indices[i], b=indices[i+1], c=indices[i+2];
        connect(a,b); connect(a,c); connect(b,a); connect(b,c); connect(c,a); connect(c,b);
      }
      const smoothVertices=[];
      for (const [id,adjacent] of neighbours) {
        const i=6*id, x=vertices[i], y=vertices[i+1], z=vertices[i+2];
        const amount=smooth(15,38,z)*(1-smooth(p.nosePlane-12,p.nosePlane,z))*
          (1-smooth(46,55,Math.abs(x)))*smooth(143,161,y)*(1-smooth(228,236,y));
        if (amount) smoothVertices.push({i,amount,adjacent:[...adjacent].map(k=>6*k)});
      }
      for (let pass=0;pass<8;pass++) {
        const before=vertices.slice();
        for (const {i,amount,adjacent} of smoothVertices) {
          let dx=0,dy=0,dz=0,weight=0;
          for (const k of adjacent) {
            const x=before[k]-before[i], y=before[k+1]-before[i+1], z=before[k+2]-before[i+2];
            const w=1/Math.max(0.5,Math.hypot(x,y,z));
            dx+=w*x;dy+=w*y;dz+=w*z;weight+=w;
          }
          vertices[i]+=0.66*amount*dx/weight;
          vertices[i+1]+=0.66*amount*dy/weight;
          vertices[i+2]+=0.66*amount*dz/weight;
        }
      }
    });
    part('tail', 1, [p.tailX,p.tailY,p.tailZ+12], () => ball(9, 18, (x,y,z) =>
      [p.tailX+x*p.tailRadius, p.tailY + y*p.tailRadius, p.tailZ + z*p.tailRadius]));
    for (const side of [-1, 1]) {
      const y = p.eyeY;
      const hi = p.profile.findIndex(row => row[0] > y);
      const lo = p.profile[hi-1], mix = (y - lo[0]) / (p.profile[hi][0] - lo[0]);
      const row = lo.map((n,k) => n + (p.profile[hi][k] - n) * mix);
      const angle = side*p.eyeAngle, center = bodyPoint(row, angle);
      const left = bodyPoint(row, angle-0.002), right = bodyPoint(row, angle+0.002);
      const tangent = unit([right[0]-left[0], 0, right[2]-left[2]]);
      part('eye', 2, center, () => ball(7, 14, (x,y,z) => [
        center[0] + tangent[0]*x*p.eyeWidth - tangent[2]*(z*2.7+0.4),
        center[1] + y*p.eyeHeight,
        center[2] + tangent[2]*x*p.eyeWidth + tangent[0]*(z*2.7+0.4)
      ]));
      const hip = [side*p.legSpace,60*p.legHeight,p.legZ+(side>0?p.farStep:0)];
      // Sole, toe box and shin share a continuous surface. The feet turn slightly out.
      const boot = [[0,0,0,7],[1,9,13,7],[3,12.7,18,7],[7,14,20,7],
        [11,13.8,20,7],[15,12,17,6],[18,9.8,12,3],[20,9.3,9.5,1],[24,9,9,0],
        [48,9.2,9.4,0],[62,9.5,9.5,0],[64,0,0,0]];
      part('leg'+side, 2, hip, () => surface(boot.length-1, 18, (i,a) => {
        const [h,w,d,offset] = boot[i], turn = side*p.toeAngle;
        const x = Math.sin(a)*w*p.legWidth/9.2, z = (Math.cos(a)*d + offset)*p.shoeLength;
        return [hip[0] - side*p.shinLean*smooth(15,62,h) + x*Math.cos(turn) + z*Math.sin(turn), h*p.legHeight, hip[2] - x*Math.sin(turn) + z*Math.cos(turn)];
      }));
      const shoulder = [side*p.armSpace,p.armY-(side>0?p.farArmDrop:0),p.armZ];
      // Shoulder to palm and three tapered fingertips, in shoulder-local coordinates.
      const sleeve = [[-69,17,-1,0],[-68,17,-1,4.4],[-65,17,-1,6.3],[-59,17,-2,7.5],
        [-53,16,-3,7.4],[-48,15.7,-4.5,6.8],[-40,15,-6,6.6],[-28,13,-6.5,6.7],
        [-17,9.3,-5.6,7.1],[-8,5.6,-3.5,7.4],[-2,2,-1.5,6.7],[2,0,0,4.6],[4,0,0,0]];
      function armPoint(x,y,z) {
        const forearm=smooth(30,63,-y), twist=-side*p.wristTurn*forearm;
        const axis=side*17*p.armSpread, lateral=side*x*p.armSpread-axis;
        const reach=side>0?p.farArmForward*smooth(-2,65,-y)+p.armUpperReach*(1-forearm):0;
        return [shoulder[0]+axis+lateral*Math.cos(twist)+z*Math.sin(twist)+side*p.palmSpread*smooth(44,67,-y),
          shoulder[1]+y*p.armLength, shoulder[2]+z*Math.cos(twist)-lateral*Math.sin(twist)+reach];
      }
      part('arm'+side, 2, shoulder, () => {
        surface(sleeve.length-1, 14, (i,a) => {
          const [h,x,z,r] = sleeve[i];
          return armPoint(x + side*r*Math.sin(a)*p.armWidth, h, z + 1.04*r*Math.cos(a)*p.armWidth);
        });
        for (const [x,y,z,rx,ry,rz,tilt] of [[17,-66,-4,4,7.2,4,-0.12],[18,-66.5,2,4,7.5,3.8,0.1],[12.8,-59.4,p.thumbReach,3.8,9.3,3.8,-0.55]]) {
          ball(6, 10, (u,v,w) => armPoint(x+side*rx*u, y+ry*v*Math.cos(tilt)-rz*w*Math.sin(tilt), z+ry*v*Math.sin(tilt)+rz*w*Math.cos(tilt)));
        }
      });
    }
    for (let i=0;i<indices.length;i+=3) {
      const a=indices[i], b=indices[i+1], c=indices[i+2];
      const ia = a * 6, ib = b * 6, ic = c * 6;
      const ux = vertices[ib] - vertices[ia], uy = vertices[ib+1] - vertices[ia+1], uz = vertices[ib+2] - vertices[ia+2];
      const vx = vertices[ic] - vertices[ia], vy = vertices[ic+1] - vertices[ia+1], vz = vertices[ic+2] - vertices[ia+2];
      const nx = uy*vz - uz*vy, ny = uz*vx - ux*vz, nz = ux*vy - uy*vx;
      for (const offset of [ia, ib, ic]) {
        vertices[offset+3] += nx; vertices[offset+4] += ny; vertices[offset+5] += nz;
      }
    }
    for (let i = 3; i < vertices.length; i += 6) {
      const len = Math.hypot(vertices[i],vertices[i+1],vertices[i+2]) || 1;
      vertices[i] /= len; vertices[i+1] /= len; vertices[i+2] /= len;
    }
    return {vertices: new Float32Array(vertices), indices: new Uint16Array(indices), parts};
  }

  // Camera-space softbox lighting. The nose boundary is a plane through the muzzle,
  // as in the side elevation. All lighting and contact shading follow the surface.
  const VS = `
    attribute vec3 position, normal;
    uniform vec3 pivot;
    uniform vec4 motion; // joint angle, body lean, vertical stretch, lift
    uniform vec2 camera, offset, frame;
    uniform float lens;
    varying vec3 N, P, V;
    vec3 rotX(vec3 p,float a) {float s=sin(a), c=cos(a);return vec3(p.x,c*p.y-s*p.z,s*p.y+c*p.z);}
    vec3 rotY(vec3 p,float a) {float s=sin(a), c=cos(a);return vec3(c*p.x+s*p.z,p.y,-s*p.x+c*p.z);}
    void main() {
      P=position;
      vec3 q=pivot+rotX(position-pivot,motion.x);
      q.y*=motion.z;
      q=rotX(q,motion.y);
      q.y+=motion.w-130.0;
      V=rotX(rotY(q,camera.x),camera.y);
      vec3 n=rotX(normal,motion.x); n.y/=motion.z;
      N=rotX(rotY(rotX(n,motion.y),camera.x),camera.y);
      float w=1.0-lens*V.z;
      gl_Position=vec4((V.xy+offset*w)*frame,-V.z*0.002,w);
    }`;
  // Low-order spherical harmonics for the diffuse studio illumination, followed
  // by contact occlusion. The ink adds two broad softbox reflections.
  const FUR_LIGHT = [0.87812, 0.01110, 0.06096, 0.05936, -0.01605, 0.00468, 0.07114, -0.01986, -0.00910, 0.03179, -0.16465, -0.16942, -0.29281, -0.20149];
  const INK_LIGHT = [0.02260, 0.02151, 0.02843, 0.03751, 0.18000, 0.05380, 0.06730, 0.05233, -0.06073];
  const NOSE_LIGHT = [0.09572, 0.03636, 0.04502, -0.03708, 0.18000, 0.15855, 0.03672, 0.00000, -0.03000];
  function coefficients(values,a,b) { return values.slice(a,b).map(v=>v.toFixed(5)).join(','); }
  const FS = `
    precision highp float;
    varying vec3 N,P,V;
    uniform float material;
    uniform vec2 noseCut;
    void main() {
      vec3 n=normalize(N);
      float seam=P.z-(noseCut.x+noseCut.y*(P.y-201.0));
      float ink=material>1.5?1.0:(material<0.5?smoothstep(-0.45,0.45,seam):0.0);
      vec3 d=(P-vec3(0.0,157.0,59.0))/vec3(40.0,24.0,33.0);
      vec3 arm=(vec3(abs(P.x),P.y,P.z)-vec3(64.0,102.0,-3.0))/vec3(16.0,48.0,22.0);
      vec3 contact=vec3(exp(-dot(d,d)),exp(-dot(arm,arm)),0.0);
      if(material>0.5) {
        vec3 joint=(P-vec3(-31.0,88.0,-48.0))/vec3(26.0,23.0,24.0);
        contact=vec3(0.0,0.0,exp(-dot(joint,joint)));
      }
      float rim=pow(1.0-min(abs(n.z),1.0),3.0);
      float baseAO=material<0.5?1.0-smoothstep(51.0,86.0,P.y):0.0;
      float fur=${FUR_LIGHT[0].toFixed(5)}+dot(vec3(${coefficients(FUR_LIGHT,1,4)}),n)
        +dot(vec3(${coefficients(FUR_LIGHT,4,7)}),n.xyz*n.yzx)
        +dot(vec3(${coefficients(FUR_LIGHT,7,10)}),vec3(n.x*n.x-n.y*n.y,3.0*n.z*n.z-1.0,rim))
        +dot(vec3(${coefficients(FUR_LIGHT,10,13)}),contact)+baseAO*${FUR_LIGHT[13].toFixed(5)};
      float spec=pow(max(0.0,dot(n,vec3(0.43,0.48,0.765))),9.0);
      float fill=pow(max(0.0,dot(n,vec3(-0.61,0.46,0.645))),8.0);
      float strip=pow(max(0.0,dot(normalize(n.xz+vec2(0.00001)),vec2(0.63,0.777))),14.0);
      float jointAO=material>1.5?exp(-pow(abs(P.y-53.0)/15.0,2.0)):0.0;
      float dark;
      if(material<0.5) {
        dark=${NOSE_LIGHT[0].toFixed(5)}+dot(vec3(${coefficients(NOSE_LIGHT,1,4)}),n)
          +dot(vec3(${coefficients(NOSE_LIGHT,4,7)}),vec3(rim,spec,fill))
          +${NOSE_LIGHT[7].toFixed(5)}*strip;
      } else {
        dark=${INK_LIGHT[0].toFixed(5)}+dot(vec3(${coefficients(INK_LIGHT,1,4)}),n)
          +dot(vec3(${coefficients(INK_LIGHT,4,7)}),vec3(rim,spec,fill))
          +dot(vec2(${coefficients(INK_LIGHT,7,9)}),vec2(strip,jointAO));
      }
      gl_FragColor=vec4(vec3(mix(clamp(fur,0.0,0.985),max(dark,0.014),ink)),1.0);
    }`;

  function createRenderer(gl, params) {
    const program = gl.createProgram(), shaders = [], buffers = [];
    try {
      for (const [type,source] of [[gl.VERTEX_SHADER,VS],[gl.FRAGMENT_SHADER,FS]]) {
        const shader = gl.createShader(type);
        shaders.push(shader);
        gl.shaderSource(shader,source); gl.compileShader(shader);
        if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
        gl.attachShader(program,shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
      buffers.push(gl.createBuffer(), gl.createBuffer());
    } catch (error) {
      gl.deleteProgram(program);
      throw error;
    } finally {
      shaders.forEach(s => gl.deleteShader(s));
    }
    const u = {};
    for (const key of ['pivot','motion','camera','offset','frame','lens','material','noseCut']) u[key] = gl.getUniformLocation(program,key);
    const position = gl.getAttribLocation(program,'position'), normal = gl.getAttribLocation(program,'normal');
    let model;
    function upload(p) {
      const mesh = buildMesh(p);
      gl.bindBuffer(gl.ARRAY_BUFFER,buffers[0]);
      gl.bufferData(gl.ARRAY_BUFFER,mesh.vertices,gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,buffers[1]);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,mesh.indices,gl.STATIC_DRAW);
      model = mesh;
    }
    upload(params);
    function draw(p, pose, width, height) {
      gl.useProgram(program);
      gl.viewport(0,0,width,height);
      gl.enable(gl.DEPTH_TEST);
      gl.clearColor(0,0,0,0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.bindBuffer(gl.ARRAY_BUFFER,buffers[0]);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,buffers[1]);
      gl.enableVertexAttribArray(position); gl.vertexAttribPointer(position,3,gl.FLOAT,false,24,0);
      gl.enableVertexAttribArray(normal); gl.vertexAttribPointer(normal,3,gl.FLOAT,false,24,12);
      const scale = Math.min(width,height)/320*p.zoom;
      gl.uniform2f(u.frame,2*scale/width,2*scale/height);
      gl.uniform1f(u.lens,p.zoom*Math.tan(p.fov/2)/160);
      gl.uniform2f(u.offset,p.tx,p.ty);
      gl.uniform2f(u.camera,p.yaw+pose.yaw,p.pitch);
      gl.uniform2f(u.noseCut,p.nosePlane,p.noseTilt);
      for (const part of model.parts) {
        gl.uniform3fv(u.pivot,part.pivot);
        gl.uniform4f(u.motion,pose[part.name] || 0,pose.lean,pose.stretch,pose.lift);
        gl.uniform1f(u.material,part.material);
        gl.drawElements(gl.TRIANGLES,part.count,gl.UNSIGNED_SHORT,2*part.start);
      }
    }
    return {draw,upload,triangles:model.indices.length/3,dispose() {
      gl.useProgram(null); buffers.forEach(b => gl.deleteBuffer(b)); gl.deleteProgram(program);
    }};
  }

  function rest() {
    return {yaw:0,lean:0,stretch:1,lift:0,tail:0,'arm-1':0,arm1:0,'leg-1':0,leg1:0};
  }
  function poseAt(state,t) {
    const p = rest(), s = Math.sin;
    if (state === 'idle') {
      const breath = s(t*TAU/4.8);
      p.stretch += 0.006*breath;
      p.yaw = 0.013*s(t*TAU/6.4);
      p['arm-1'] = 0.034*breath; p.arm1 = -0.026*breath;
      p.tail = breath*0.055;
    } else if (state === 'sniff') {
      const inhale = (1-Math.cos(t*6.8))/2;
      p.lean = 0.032*inhale; p.stretch += 0.023*inhale;
      p.yaw = 0.046*s(t*3.4); p['arm-1'] = p.arm1 = -0.095*inhale;
    } else if (state === 'run') {
      const step = s(t*9);
      p.lift = 4.3*step*step; p.lean = 0.035*step*step;
      p['leg-1'] = -0.32*step; p.leg1 = -p['leg-1'];
      p['arm-1'] = 0.32*step; p.arm1 = -p['arm-1']; p.tail = 0.13*step;
    } else if (state === 'land' && t < 0.86) {
      if (t < 0.16) p.stretch -= 0.037*s(Math.PI*t/0.16);
      else if (t < 0.62) {
        const arc = s(Math.PI*(t-0.16)/0.46);
        p.lift = 15*arc; p.stretch += 0.014*arc; p['arm-1'] = p.arm1 = -0.28*arc;
      } else p.stretch -= 0.052*s(Math.PI*(t-0.62)/0.24);
    }
    return p;
  }

  const contextOptions = {alpha:true, antialias:true, premultipliedAlpha:true};
  function contextFor(canvas) {
    return canvas.getContext('webgl',contextOptions) || canvas.getContext('experimental-webgl',contextOptions);
  }
  let supportCache;
  function supported() {
    if (supportCache === undefined) {
      try {
        const gl = contextFor(document.createElement('canvas'));
        supportCache = !!gl;
        if (gl) gl.getExtension('WEBGL_lose_context')?.loseContext();
      } catch (_) { supportCache = false; }
    }
    return supportCache;
  }

  function mount(canvas, opts = {}) {
    opts = opts || {};
    const poster = opts.poster;
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)') || {matches:false};
    const layers = [canvas,poster].filter(Boolean);
    const saved = layers.map(el => [el.style.opacity,el.style.transition,el.hidden]);
    let state = STATES.includes(opts.state) ? opts.state : 'idle';
    let renderer, gl, raf = 0, visible = true, alive = true, shown = false;
    let elapsed = 0, hold = 0, lastTime = null, pose = rest(), from = rest();
    let observer, resizeObserver, ungroup;
    function groupLayers() {
      const parent = canvas.parentElement;
      if (!poster || poster.parentElement !== parent || parent?.children.length !== 2 ||
          !window.CSS?.supports('mix-blend-mode','plus-lighter')) return;
      const bg = getComputedStyle(parent);
      if (bg.backgroundImage !== 'none' || bg.backgroundColor !== 'rgba(0, 0, 0, 0)') return;
      // Add coverage within the transparent pair. Ordinary source-over mixing
      // drops two half-opaque silhouettes to 75% coverage at the midpoint.
      const values = [parent.style.isolation,canvas.style.mixBlendMode,poster.style.mixBlendMode];
      parent.style.isolation = 'isolate';
      canvas.style.mixBlendMode = poster.style.mixBlendMode = 'plus-lighter';
      ungroup = () => {
        [parent.style.isolation,canvas.style.mixBlendMode,poster.style.mixBlendMode] = values;
        ungroup = null;
      };
    }
    function resetLayers() {
      ungroup?.();
      shown = false;
      canvas.style.transition = 'none'; canvas.style.opacity = '0';
      if (poster) {
        poster.style.transition = 'none'; poster.style.opacity = '1'; poster.hidden = false;
      }
    }
    function reveal() {
      shown = true;
      groupLayers();
      // Commit the initial zero-opacity frame before starting both CSS transitions.
      void canvas.offsetWidth;
      canvas.style.transition = poster ? 'opacity 240ms linear' : 'none';
      canvas.style.opacity = '1';
      if (poster) {
        poster.style.transition = 'opacity 240ms linear'; poster.style.opacity = '0';
        // The first GPU submission can stall the main thread. A wall-clock timer
        // could hide the GIF before the compositor even presents the first blend.
        if (poster.getAnimations && !poster.getAnimations().length && getComputedStyle(poster).opacity === '0') {
          poster.hidden = true; ungroup?.();
        }
      }
    }
    function allowed() { return alive && visible && !document.hidden && !media.matches && renderer; }
    function stop() { cancelAnimationFrame(raf); raf = 0; lastTime = null; }
    function kick() { if (allowed() && !raf) raf = requestAnimationFrame(frame); }
    function frame(timestamp) {
      raf = 0;
      if (!allowed()) return;
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) { lastTime = null; return; }
      const dt = lastTime === null ? 0 : Math.min(0.08,(timestamp-lastTime)/1000);
      // Even a mount requested mid-run crossfades against the registered idle pose.
      elapsed += Math.max(0,dt-hold);
      hold = Math.max(0,hold-dt);
      lastTime = timestamp;
      const dpr = Math.min(2,window.devicePixelRatio || 1);
      const width = Math.max(1,Math.round(w*dpr)), height = Math.max(1,Math.round(h*dpr));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      pose = poseAt(state,state === 'idle' ? Math.max(0,elapsed-0.18) : elapsed);
      const blend = smooth(0,0.18,elapsed);
      for (const key in pose) pose[key] = from[key]*(1-blend) + pose[key]*blend;
      renderer.draw(FIT,pose,width,height);
      if (gl.isContextLost()) return;
      if (!shown) { gl.flush(); reveal(); }
      if (state === 'land' && elapsed >= 0.86) setState('idle');
      kick();
    }
    function init() {
      resetLayers();
      if (!alive) return;
      if (media.matches) { if (poster) canvas.hidden = true; return; }
      if (!renderer) {
        try {
          gl = contextFor(canvas);
          if (!gl || gl.isContextLost()) return;
          renderer = createRenderer(gl,FIT);
        } catch (_) { return; }
      }
      canvas.hidden = false;
      elapsed = 0; hold = poster ? 0.24 : 0; lastTime = null; from = rest(); pose = rest();
      kick();
    }
    function visibility() { if (allowed()) kick(); else stop(); }
    function motionChanged() { stop(); init(); }
    function lost(event) { event.preventDefault(); stop(); renderer = null; resetLayers(); }
    function setState(next) {
      if (!STATES.includes(next)) next = 'idle';
      if (next === state && next !== 'land') return;
      from = {...pose}; elapsed = 0; state = next; lastTime = null; kick();
    }
    function faded(event) {
      if (event.target === poster && event.propertyName === 'opacity' && shown) {
        poster.hidden = true; ungroup?.();
      }
    }
    poster?.addEventListener('transitionend',faded);
    canvas.addEventListener('webglcontextlost',lost);
    canvas.addEventListener('webglcontextrestored',init);
    document.addEventListener('visibilitychange',visibility);
    if (media.addEventListener) media.addEventListener('change',motionChanged);
    else media.addListener?.(motionChanged);
    if (typeof IntersectionObserver !== 'undefined') {
      visible = false;
      observer = new IntersectionObserver(entries => { visible = entries[entries.length-1].isIntersecting; visibility(); });
      observer.observe(canvas);
    }
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(kick);
      resizeObserver.observe(canvas);
    } else window.addEventListener('resize',kick);
    init();
    const api = {setState,getState:() => state,get triangles() { return renderer?.triangles || 0; },destroy() {
      if (!alive) return;
      alive = false; stop(); ungroup?.();
      poster?.removeEventListener('transitionend',faded);
      observer?.disconnect(); resizeObserver?.disconnect();
      window.removeEventListener('resize',kick);
      document.removeEventListener('visibilitychange',visibility);
      if (media.removeEventListener) media.removeEventListener('change',motionChanged);
      else media.removeListener?.(motionChanged);
      canvas.removeEventListener('webglcontextlost',lost);
      canvas.removeEventListener('webglcontextrestored',init);
      if (renderer) { renderer.dispose(); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); }
      layers.forEach((el,i) => { [el.style.opacity,el.style.transition,el.hidden] = saved[i]; });
    }};
    // Legacy callers without a poster use a falsy result to select their own image.
    if (!poster && !renderer) { api.destroy(); return null; }
    return api;
  }
  return {mount,supported,STATES};
});

;
// 有理由赞同 / 反对：本地优先（localStorage），尽力同步 POST /api/votes。UMD → window.Votes
(function (root) {
  const KEY = 'kanshan.votes.v2';
  const CID_KEY = 'kanshan.cid';
  const PRIVACY_KEY = 'kanshan.privacy.ok';
  // id 与 Score.humanScore(agg) 的字段一致：solid/logic/agree/fake/fallacy/oppose
  const REASONS = [
    { id: 'agree', stance: 'up', label: '认同观点' },
    { id: 'logic', stance: 'up', label: '逻辑缜密' },
    { id: 'solid', stance: 'up', label: '证据扎实' },
    { id: 'oppose', stance: 'down', label: '反对观点' },
    { id: 'fallacy', stance: 'down', label: '逻辑谬误' },
    { id: 'fake', stance: 'down', label: '证据不实' },
  ];
  const LIMITS = { quote: 120, comment: 140 };

  const store = {
    get(k, d) { try { const v = root.localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { root.localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 隐私模式等：忽略 */ } },
  };

  function cid() {
    let c = store.get(CID_KEY, '');
    if (!c) { c = 'u' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); store.set(CID_KEY, c); }
    return c;
  }
  const all = () => store.get(KEY, {});
  const mine = (url) => all()[url] || null;
  const remote = {}; // url -> 服务端聚合（已含本人）

  function emptyAgg() { const a = { n: 0 }; REASONS.forEach((r) => { a[r.id] = 0; }); return a; }
  function localAgg(url) {
    const a = emptyAgg(); const v = mine(url);
    if (v) { a.n = 1; if (a[v.reason] != null) a[v.reason] = 1; }
    return a;
  }
  // 聚合：服务端数据优先（已包含本人投票），否则只计本机
  function agg(url) {
    const r = remote[url];
    if (r && Number.isFinite(+r.n)) {
      const a = emptyAgg(); a.n = +r.n; REASONS.forEach((x) => { a[x.id] = +r[x.id] || 0; });
      return a;
    }
    return localAgg(url);
  }

  function sanitize(v) {
    const reason = REASONS.find((r) => r.id === v.reason);
    if (!reason) throw new Error('请选择一个理由');
    return {
      url: String(v.url || ''), stance: reason.stance, reason: reason.id,
      quotes: (v.quotes || []).map((q) => String(q).trim().slice(0, LIMITS.quote)).filter(Boolean).slice(0, 3),
      comment: String(v.comment || '').trim().slice(0, LIMITS.comment), ts: Date.now(),
    };
  }

  async function submit(v, { sync = true } = {}) {
    const vote = sanitize(v);
    const db = all(); db[vote.url] = vote; store.set(KEY, db);
    if (!sync || !root.Net) return { ok: true, local: true, agg: agg(vote.url) };
    try {
      const r = await root.Net.fetch('./api/votes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...vote, cid: cid() }) });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d && d.agg) remote[vote.url] = d.agg;
      return { ok: true, synced: r.ok, agg: agg(vote.url) };
    } catch (e) {
      return { ok: true, synced: false, agg: agg(vote.url) };
    }
  }

  async function pull(urls) {
    if (!urls || !urls.length || !root.Net) return;
    try {
      const r = await root.Net.fetch('./api/votes?urls=' + encodeURIComponent(urls.join(',')));
      if (!r.ok) return;
      const d = await r.json();
      const m = (d && (d.agg || d.votes || d)) || {};
      Object.keys(m).forEach((u) => { if (m[u] && typeof m[u] === 'object') remote[u] = m[u]; });
    } catch (e) { /* 尽力而为 */ }
  }

  // 真人分：优先 window.Score.humanScore（同一公式），否则本地兜底
  function human(url) {
    const a = agg(url);
    if (root.Score && typeof root.Score.humanScore === 'function') return { ...root.Score.humanScore(a), agg: a };
    const score = 2 * a.solid + a.logic + a.agree - 2 * a.fake - a.fallacy - a.oppose;
    return a.n < 3 ? { status: 'pending', label: '待更多评价', n: a.n, score: null, agg: a } : { status: 'ok', n: a.n, score, agg: a };
  }

  const privacyAccepted = () => !!store.get(PRIVACY_KEY, false);
  const acceptPrivacy = () => store.set(PRIVACY_KEY, true);

  const api = { REASONS, LIMITS, cid, mine, agg, submit, pull, human, privacyAccepted, acceptPrivacy };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Votes = api;
})(typeof window !== 'undefined' ? window : globalThis);

;
// 首屏登录与本站会话。OAuth 访问令牌只存在于服务端。
(() => {
  'use strict';
  const request = window.fetch.bind(window);
  const storageKey = 'kanshan.session.v1';
  const voteNotice = document.querySelector('#privacy li:nth-child(2)');
  const anonymousNotice = voteNotice?.cloneNode(true);
  let session = '', user = null, required = false;
  let attempt = null, gate, account, progressTimer, prewarming = false, modelPct = null;
  let closeTimer, retryConfig = false;

  function save(token, profile) {
    session = token;
    user = profile;
    try {
      if (token) localStorage.setItem(storageKey, token);
      else localStorage.removeItem(storageKey);
    } catch { /* 禁用第三方存储时会话保留在 iframe 内存中。 */ }
    renderAccount();
  }

  function stopAttempt() {
    if (attempt) clearInterval(attempt.timer);
    attempt = null;
  }

  function renderAccount() {
    account?.remove();
    account = null;
    if (voteNotice) {
      if (user) voteNotice.textContent = '提交评价会将回答链接、立场、理由、划线句和评论同步到本站，并关联你的知乎用户标识。公开结果只显示汇总票数。';
      else voteNotice.replaceChildren(...anonymousNotice.cloneNode(true).childNodes);
    }
    if (!user) return;
    account = document.createElement('details');
    account.className = 'auth-account';
    account.innerHTML = '<summary><span class="auth-avatar"></span><span class="auth-name"></span></summary><button type="button">退出登录</button>';
    const avatar = account.querySelector('.auth-avatar');
    avatar.textContent = Array.from(user.name)[0];
    if (user.avatar) {
      const image = new Image();
      image.alt = '';
      image.referrerPolicy = 'no-referrer';
      image.onload = () => avatar.replaceChildren(image);
      image.src = user.avatar;
    }
    account.querySelector('.auth-name').textContent = user.name;
    account.querySelector('button').onclick = logout;
    document.querySelector('.masthead').append(account);
  }

  function updateProgress() {
    const embed = window.Embed;
    if (!embed) return;
    let value = typeof embed.progress === 'function' ? embed.progress() : embed.progress;
    if (value && typeof value === 'object') value = value.total > 0 ? value.loaded / value.total * 100 : 0;
    const ready = embed.ready?.() ?? (prewarming && modelPct === 100);
    const pct = ready ? 100 : Number.isFinite(value) ? value : modelPct;
    const block = gate.querySelector('.auth-model');
    block.hidden = pct == null || embed.state === 'off' || embed.state === 'error';
    if (block.hidden) return;
    const rounded = ready ? 100 : Math.min(99, Math.max(0, Math.round(pct)));
    block.querySelector('span').textContent = ready ? '端侧模型已就绪' : '端侧模型准备中 ' + rounded + '%';
    block.querySelector('progress').value = rounded;
  }

  function startProgress() {
    if (new URLSearchParams(location.search).get('embed') === '0' || !window.Embed) return;
    if (!prewarming && window.Embed.progress == null && window.Embed.load) {
      prewarming = true;
      modelPct = 0;
      // 兼容只提供 load(onProgress) 的端侧模块；新版模块由应用自行预热。
      window.Embed.load(pct => { modelPct = Math.min(pct, 99); }).then(ok => { modelPct = ok ? 100 : null; }, () => { modelPct = null; });
    }
    updateProgress();
    clearInterval(progressTimer);
    progressTimer = setInterval(updateProgress, 500);
  }

  function makeGate() {
    gate = document.createElement('dialog');
    gate.className = 'auth-gate';
    gate.setAttribute('aria-labelledby', 'auth-title');
    gate.setAttribute('aria-describedby', 'auth-value');
    gate.innerHTML = `<div class="auth-card">
      <div class="auth-visual" aria-hidden="true"><img src="./kanshan.png" alt=""></div>
      <div class="auth-copy"><h2 id="auth-title">看山闻闻<span>·</span>真实度搜索</h2>
      <p id="auth-value">找亲历回答，看哪些细节有独立来源印证。</p>
      <button type="button" class="auth-login" autofocus>用知乎账号登录</button>
      <p class="auth-note">仅用知乎公开资料登录，不会代你发布内容。</p>
      <p class="auth-status" role="status"></p>
      <a class="auth-tab" target="_blank" rel="noopener noreferrer" hidden>在新标签页中登录 ↗</a></div>
      <div class="auth-model" hidden><span></span><progress max="100" value="0" aria-label="端侧模型准备进度"></progress></div>
    </div>`;
    document.body.append(gate);
    gate.addEventListener('cancel', e => e.preventDefault());
    gate.addEventListener('keydown', e => {
      if (e.key !== 'Tab') return;
      const actions = [...gate.querySelectorAll('button:not(:disabled), a[href]:not([hidden])')];
      const first = actions[0], last = actions[actions.length - 1];
      if ((e.shiftKey && document.activeElement === first) || (!e.shiftKey && document.activeElement === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    });
    gate.querySelector('button').onclick = () => retryConfig ? initialize() : startLogin();
  }

  function say(message) { gate.querySelector('.auth-status').textContent = message; }

  function showGate(message = '') {
    if (!gate) makeGate();
    clearTimeout(closeTimer);
    gate.classList.remove('auth-leaving');
    if (!gate.open) gate.showModal();
    gate.querySelector('.auth-login').textContent = retryConfig ? '重新连接' : '用知乎账号登录';
    document.documentElement.classList.add('auth-locked');
    if (!attempt) {
      gate.querySelector('.auth-tab').hidden = true;
      say(message);
    }
    startProgress();
  }

  function hideGate() {
    stopAttempt();
    clearInterval(progressTimer);
    if (!gate?.open) return;
    gate.classList.add('auth-leaving');
    closeTimer = setTimeout(() => {
      gate.close();
      document.documentElement.classList.remove('auth-locked');
      document.querySelector('#q')?.focus({ preventScroll: true });
    }, 160);
  }

  async function profile(token) {
    const response = await request('./auth/me', { headers: { 'X-Kanshan-Session': token }, signal: AbortSignal.timeout(8000) });
    if (response.status === 401) return null;
    if (!response.ok) throw new Error();
    const { user } = await response.json();
    if (!user?.sub || !user.name) throw new Error();
    return user;
  }

  async function accept(flow) {
    if (flow.validating || attempt !== flow) return;
    flow.validating = true;
    try {
      const result = await profile(flow.token);
      if (attempt !== flow) return;
      if (result) { save(flow.token, result); hideGate(); }
      else { stopAttempt(); showGate('登录信息已过期，请再试一次。'); }
    } catch {
      if (attempt === flow) say('正在重新连接，确认登录结果…');
    } finally { flow.validating = false; }
  }

  window.addEventListener('message', e => {
    const flow = attempt;
    if (!flow || e.origin !== location.origin || e.data?.type !== 'kanshan:auth' ||
        !flow.popup || e.source !== flow.popup || typeof e.data.token !== 'string') return;
    flow.token = e.data.token;
    accept(flow);
  });

  async function poll(flow) {
    if (flow.popup?.closed && !flow.closedAt) flow.closedAt = Date.now();
    if (Date.now() >= Math.min(flow.expires, flow.closedAt ? flow.closedAt + 10000 : Infinity)) {
      stopAttempt();
      showGate('没有完成登录，再试一次');
      return;
    }
    if (flow.token) return accept(flow);
    if (flow.polling) return;
    flow.polling = true;
    try {
      const response = await request('./auth/poll?h=' + flow.nonce, { signal: AbortSignal.timeout(5000) });
      if (response.status !== 200) return;
      const { token } = await response.json();
      if (attempt === flow && typeof token === 'string') { flow.token = token; await accept(flow); }
    } catch { /* 网络短暂中断时，在原时限内继续轮询。 */ }
    finally { flow.polling = false; }
  }

  function startLogin() {
    stopAttempt();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const nonce = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const url = './auth/start?h=' + nonce;
    const popup = window.open(url, 'kanshan-login', 'popup,width=520,height=760');
    const flow = { nonce, popup, expires: Date.now() + 300000 };
    attempt = flow;
    flow.timer = setInterval(() => poll(flow), 1500);
    const link = gate.querySelector('.auth-tab');
    link.href = url;
    link.hidden = !!popup;
    say(popup ? '请在知乎窗口中确认登录。' : '浏览器拦截了弹窗。请在新标签页中继续登录。');
  }

  async function logout() {
    stopAttempt();
    save('', null);
    if (required) showGate();
    try { await request('./auth/logout', { method: 'POST', signal: AbortSignal.timeout(5000) }); } catch { /* 本地会话已删除。 */ }
  }

  async function initialize() {
    try {
      const result = await request('./api/config', { signal: AbortSignal.timeout(8000) });
      // GitHub Pages 静态演示没有服务端配置接口。
      if (result.status === 404) { required = false; retryConfig = false; hideGate(); return; }
      if (!result.ok) throw new Error();
      const { auth } = await result.json();
      if (typeof auth?.enabled !== 'boolean' || typeof auth?.required !== 'boolean') throw new Error();
      required = auth.enabled && auth.required;
      retryConfig = false;
      if (auth.enabled) {
        let saved;
        try { saved = localStorage.getItem(storageKey); } catch { /* 私密浏览 */ }
        if (saved) {
          const result = await profile(saved);
          save(result ? saved : '', result);
        }
      }
      if (required && !user) showGate();
      else hideGate();
    } catch {
      retryConfig = true;
      showGate('暂时无法确认登录状态，请重新连接。');
    } finally { document.documentElement.classList.add('auth-initialized'); }
  }

  const ready = initialize();
  window.Auth = { ready, user: () => user, token: () => session, logout,
    async require() {
      await ready;
      if (retryConfig || (required && !user)) { showGate(); return false; }
      return true;
    },
  };
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, document.baseURI);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return request(input, init);
    await ready;
    const sent = session;
    if (sent) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      headers.set('X-Kanshan-Session', sent);
      init = { ...init, headers };
    }
    const response = await request(input, init);
    if (response.status === 401) {
      const body = await response.clone().json().catch(() => null);
      if (body?.error?.code === 'LOGIN_REQUIRED' && sent === session) {
        required = true;
        save('', null);
        showGate();
      }
    }
    return response;
  };
})();

;
// 看山闻闻 v2 · 真实度搜索 —— 前端编排（零依赖）。他人模块（Score/Corroborate/Embed/Kanshan3D/Votes）均 typeof 降级。
(function () {
  'use strict';
  const W = window;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const enc = encodeURIComponent;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pad = (n, k = 3) => String(n).padStart(k, '0');
  const r1 = (x) => Math.round(x * 10) / 10;
  const has = (o, k) => !!(o && typeof o[k] === 'function');

  // ---------- 常量 ----------
  const PARAMS = new URLSearchParams(location.search);
  const MOCK = PARAMS.has('mock');
  const MOCK_STATE = PARAMS.get('state') || ''; // 开发：empty | error | quota | nocred
  const CFG = {
    verifyTop: 3, expMin: 60, windowMax: 120,
    examples: [
      { tag: '深圳湾口岸', q: '深圳湾口岸过关要多久', slug: 'shenzhen-bay-port' },
      { tag: '深港通勤', q: '深港跨境通勤是什么体验', slug: 'shenzhen-hk-commute' },
      { tag: '港卡开户', q: '在深圳工作的人怎么开香港银行卡', slug: 'hk-bank-account' },
      { tag: '香港租房', q: '在香港租房是什么体验', slug: 'hk-renting' },
      { tag: '深圳租房', q: '深圳租房踩过哪些坑', slug: 'shenzhen-renting' },
      { tag: '考研二战', q: '考研二战是一种什么体验', slug: 'kaoyan-second-try' },
    ],
  };
  const ENGINE = { pool: '站内', zhihu: '站内', global: '全网', openalex: '论文', wayback: '快照' };
  const EXCLUDE = { self: '同一内容', same_author: '同作者', reprint: '转载 / 洗稿', same_upstream: '同源通稿' };
  const STATUS = { corroborated: '已印证', unverified: '未找到印证', conflict: '存疑' };
  const SORTS = [['orig', '原始', 'RAW'], ['algo', '真实度·算法', 'ALGO'], ['human', '真实度·真人', 'HUMAN']];

  const st = { run: 0, q: '', items: [], ev: {}, sort: 'algo', source: 'live', phase: 'idle', embed: 'off', sel: {}, open: {}, extras: {} };

  // ---------- 顶栏 / 页签 ----------
  function sys(txt, cls = '') { $('#sysTxt').textContent = txt; $('#sys').className = 'sys mono ' + cls; }
  function showTab(id) {
    $$('.tab').forEach((x) => { const on = x.dataset.tab === id; x.classList.toggle('active', on); x.setAttribute('aria-selected', on); });
    $$('.panel').forEach((p) => p.classList.toggle('active', p.id === id));
    if (id === 'about') renderAbout();
  }
  $$('.tab').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

  // ---------- 刘看山（3D 优先，GIF/静态图降级） ----------
  const KS = (() => {
    const canvas = $('#ks3d'), img = $('#ksImg');
    const reduce = W.matchMedia && W.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let inst = null;
    try {
      if (W.Kanshan3D && has(W.Kanshan3D, 'mount') && (!has(W.Kanshan3D, 'supported') || W.Kanshan3D.supported())) {
        if (!reduce) inst = W.Kanshan3D.mount(canvas, { state: 'idle', poster: img }); // GIF 作加载动画，3D 就绪后无缝切换
      }
    } catch (e) { inst = null; }
    if (!inst) { canvas.hidden = true; img.hidden = false; if (reduce) img.src = './kanshan.png'; }
    function set(state, say) {
      try { inst && inst.setState(state); } catch (e) { /* 忽略 */ }
      $('#ksState').textContent = 'STATE · ' + state.toUpperCase();
      $('.ks').dataset.state = state;
      if (say) $('#bubble').innerHTML = say;
    }
    const flyTo = (el) => { try { inst && has(inst, 'flyTo') && inst.flyTo(el); } catch (e) { /* 忽略 */ } };
    return { set, flyTo };
  })();

  // ---------- 示例 ----------
  const symbols = $('#exampleSymbols');
  const sprite = symbols.childElementCount ? '' : symbols.dataset.inlineSymbols;
  const exampleArt = ['port', 'rail', 'bank', 'tower', 'key', 'books'];
  $('#examples').innerHTML = CFG.examples.map((e, i) =>
    `<button class="example" type="button" data-q="${esc(e.q)}" title="${esc(e.q)}">
      <svg class="file-art" viewBox="0 0 80 60" aria-hidden="true"><use href="${sprite}#${exampleArt[i]}"/></svg>
      <span class="file-copy"><span class="file-ref mono">Q-${pad(i + 1)} <i></i> ${esc(e.tag)}</span>
      <strong>${esc(e.q)}？</strong><span class="short-tag">${esc(e.tag)}</span></span>
      <span class="file-arrow" aria-hidden="true">↗</span></button>`).join('');
  $$('.example').forEach((b) => b.addEventListener('click', () => { $('#q').value = b.dataset.q; run(b.dataset.q); }));
  $('#form').addEventListener('submit', (e) => { e.preventDefault(); run($('#q').value); });

  // ---------- 数据访问 ----------
  async function getJSON(url) {
    const ctrl = new AbortController();
    const r = await W.Net.fetch(url, { headers: { Accept: 'application/json' }, signal: ctrl.signal }, {
      async onRetry(response) {
        // The backend explicitly directs this search to an offline snapshot.
        if (response.status !== 503 || !url.startsWith('./api/search?')) return;
        const body = await response.json().catch(() => null);
        if (body?.degrade === 'snapshot') ctrl.abort(Object.assign(new Error(body.error), { status: 503 }));
      },
    });
    let d = null;
    try { d = await r.json(); } catch (e) { /* 非 JSON */ }
    if (!r.ok) { const err = new Error((d && d.error) || 'HTTP ' + r.status); err.status = r.status; err.data = d; throw err; }
    return d;
  }
  const fail = (status, msg) => Promise.reject(Object.assign(new Error(msg), { status }));
  const api = {
    search(q) {
      if (!MOCK) return getJSON('./api/search?q=' + enc(q));
      if (MOCK_STATE === 'nocred') return fail(503, '未配置知乎开放平台凭证');
      if (MOCK_STATE === 'quota') return fail(429, '今日知乎开放平台额度已用完');
      if (MOCK_STATE === 'error') return fail(0, 'Failed to fetch');
      return sleep(600).then(() => getJSON('./mock/search.json')).then((d) => (MOCK_STATE === 'empty' ? { query: q, items: [] } : d));
    },
    verify(q, id) {
      if (MOCK) return sleep(900).then(() => getJSON(`./mock/verify-${enc(id)}.json`));
      return getJSON(`./api/verify?q=${enc(q)}&id=${enc(id)}`);
    },
    extras(q, id) { return MOCK ? Promise.resolve(null) : getJSON(`./api/extras?q=${enc(q)}&id=${enc(id)}`).catch(() => null); },
    async snapshot(q) {
      const ex = CFG.examples.find((e) => e.q === q);
      if (MOCK) return MOCK_STATE === 'error' ? fail(404, 'no snapshot') : getJSON('./mock/search.json');
      if (!ex) throw new Error('no snapshot'); // 只有示例问题有预热快照
      return getJSON(`./snapshots/${ex.slug}.json`);
    },
  };

  // ---------- 计分（与服务端同一份 shared/score.js；缺失时本地兜底同一公式） ----------
  function ensureItem(it, i) {
    const out = { ...it, id: String(it.id != null ? it.id : it.url || i), rank: it.rank != null ? it.rank : i, rel: +it.rel || 0, claims: it.claims || [] };
    if (out.E == null || !out.parts || !out.spans) {
      const a = W.Signals ? W.Signals.analyze(out.text || '') : { score: 0, parts: [], spans: [] };
      if (out.E == null) out.E = a.score;
      out.parts = out.parts || a.parts; out.spans = out.spans || a.spans;
    }
    out.tpl = templatePts(out);
    return out;
  }
  // 模板/套话扣掉的分（把负项从 logit 中移除后 E 的回升量），用于分环“模板”段
  function templatePts(it) {
    const ps = (it.parts || []).filter((p) => Number.isFinite(p.contrib));
    if (!ps.length) return 0;
    const raw = ps.reduce((s, p) => s + p.contrib, 0);
    const neg = ps.filter((p) => p.contrib < 0 && p.id !== 'nofirst').reduce((s, p) => s + p.contrib, 0);
    const sig = (x) => 100 / (1 + Math.exp(-(x - 3.2) / 1.8));
    return Math.max(0, Math.round(sig(raw - neg) - sig(raw)));
  }
  function localFinal(o) {
    const c = (x) => Math.min(1, Math.max(0, +x || 0));
    const parts = [
      { id: 'E', label: '亲历信号', pts: +o.E || 0, max: 100, reason: '规则信号', evidence: [] },
      { id: 'corr', label: '独立印证', pts: r1(15 * c(o.corr)), max: 15, reason: `Corr=${r1(c(o.corr))}`, evidence: [] },
      { id: 'contra', label: '冲突扣分', pts: r1(-12 * c(o.contra)), max: 0, reason: `Contra=${r1(c(o.contra))}`, evidence: [] },
      { id: 'copy', label: '抄袭/转载', pts: o.copy ? -10 : 0, max: 0, reason: o.copy ? '与他人内容高度重合' : '未发现', evidence: [] },
    ];
    const sum = parts.reduce((s, p) => s + p.pts, 0), total = Math.min(100, Math.max(0, sum));
    if (total !== sum) parts.push({ id: 'clamp', label: '截断到 0–100', pts: r1(total - sum), max: 0, reason: '', evidence: [] });
    const badges = o.n >= 1 ? [{ id: 'corroborated', label: `被 ${o.n} 个独立来源印证` }] : [];
    if (c(o.contra) >= 0.5) badges.push({ id: 'doubt', label: '存疑' });
    return { total: r1(total), parts, modelPts: r1(Math.min(20, 15 * (c(o.corr) - c(o.corrLexical != null ? o.corrLexical : o.corr)))), badges };
  }
  function score(it) {
    const rec = st.ev[it.id], ev = rec && rec.evidence;
    const human = W.Votes ? W.Votes.agg(it.url) : {};
    const input = {
      E: it.E, parts: it.parts, corr: ev ? +ev.corr || 0 : 0, corrLexical: ev ? (ev.corrLexical != null ? +ev.corrLexical : +ev.corr || 0) : 0,
      contra: ev ? +ev.contra || 0 : 0, copy: ev ? ev.copy : 0, llm: (ev && ev.llm) || 0, n: ev ? ev.independentCount || 0 : 0, human,
    };
    let s;
    try { s = W.Score && has(W.Score, 'finalScore') ? W.Score.finalScore(input) : localFinal(input); } catch (e) { s = localFinal(input); }
    it.s = s;
    it.R = W.Score && has(W.Score, 'rankKey') ? W.Score.rankKey(s.total, it.rel) : 0.7 * s.total + 30 * it.rel;
    it.H = W.Votes ? W.Votes.human(it.url) : { status: 'pending', n: 0, score: null };
    return s;
  }
  const scoreAll = () => st.items.forEach(score);
  const byAlgo = (a, b) => b.R - a.R;
  const byOrig = (a, b) => a.rank - b.rank;
  const byHuman = (a, b) => ((b.H.status === 'ok') - (a.H.status === 'ok')) || ((b.H.score || 0) - (a.H.score || 0)) || byAlgo(a, b);
  const sorted = (mode = st.sort) => [...st.items].sort(mode === 'orig' ? byOrig : mode === 'human' ? byHuman : byAlgo);
  const verifiedExp = (it) => it.E >= CFG.expMin && st.ev[it.id] && st.ev[it.id].evidence && (st.ev[it.id].evidence.independentCount || 0) >= 1;

  // ---------- 主流程 ----------
  async function run(q) {
    q = String(q || '').trim().slice(0, 60);
    if (!q) { $('#q').focus(); return; }
    const token = ++st.run;
    Object.assign(st, { q, items: [], ev: {}, source: 'live', phase: 'search', sel: {}, open: {}, extras: {} });
    const u = new URL(location.href); u.searchParams.set('q', q); history.replaceState(null, '', u);
    $('#search').classList.add('searched');
    banner(null); $('#toolbar').hidden = true; $('#pick').hidden = true; closeDrawer();
    $('#results').innerHTML = skeleton();
    $$('.example').forEach((b) => b.classList.toggle('on', b.dataset.q === q));
    KS.set('sniff', '嗅嗅……先在知乎里找找<b>走过这条路的人</b>。');
    sys('SEARCHING · 2 QUERIES', 'busy');

    let data;
    try {
      data = await api.search(q);
    } catch (err) {
      if (token !== st.run) return;
      const kind = err.status === 503 ? 'nocred' : err.status === 429 ? 'quota' : err.status === 404 ? 'static' : 'error';
      try { data = await api.snapshot(q); st.source = 'snapshot'; banner(kind, true); } catch (e2) {
        banner(kind, false); renderFailure(kind); KS.set('idle', kind === 'quota' ? '今天闻得太多啦，额度用完了。先试试示例问题吧。' : '呜……这次没闻到。换个问法，或者先试试示例问题。');
        sys(kind === 'quota' ? 'QUOTA · EXHAUSTED' : kind === 'nocred' ? 'NO CREDENTIAL' : 'LINK · DOWN', 'err');
        return;
      }
    }
    if (token !== st.run) return;
    if (MOCK && st.source === 'live') st.source = 'mock';
    st.q = data.query || q;
    st.items = (data.items || []).map(ensureItem);
    if (data.evidence) Object.keys(data.evidence).forEach((id) => { st.ev[id] = { evidence: data.evidence[id], state: 'done', mode: 'lexical' }; });
    if (!st.items.length) { renderEmpty(); KS.set('idle', '这个问题下没闻到内容。换个更口语的问法试试，比如加上“我”“当时”。'); sys('NO RESULT', ''); return; }
    scoreAll(); render();
    await verifyTop(token);
    if (token !== st.run) return;
    st.phase = 'done'; scoreAll(); render(); renderPick();
    sys(st.source === 'snapshot' ? 'SNAPSHOT · OFFLINE' : 'DONE · ' + st.items.length + ' FILES', 'ok');
    if (W.Embed?.ready()) refreshSemantic();
  }

  async function verifyTop(token) {
    st.phase = 'verify';
    const top = sorted('algo').slice(0, CFG.verifyTop);
    for (let i = 0; i < top.length; i++) {
      const it = top[i];
      if (st.ev[it.id] && st.ev[it.id].state === 'done') continue;
      st.ev[it.id] = { state: 'loading' };
      updateCard(it);
      KS.set('run', `去别处核对第 <b>${i + 1}</b>/${top.length} 条：<br/>“${esc((it.claims[0] && it.claims[0].text || it.title).slice(0, 28))}…”`);
      sys(`VERIFYING · ${i + 1}/${top.length}`, 'busy');
      if (st.source === 'snapshot' && !MOCK) { st.ev[it.id] = { state: 'error', error: '快照中无该条证据' }; updateCard(it); continue; }
      try {
        const d = await api.verify(st.q, it.id);
        if (token !== st.run) return;
        st.ev[it.id] = { evidence: d.evidence || d, state: 'done', mode: 'lexical' };
        api.extras(st.q, it.id).then((x) => { if (x && token === st.run) { st.extras[it.id] = x; } });
      } catch (err) {
        if (token !== st.run) return;
        st.ev[it.id] = { state: 'error', error: err.status === 429 ? '额度不足，仅召回池互证' : '印证暂不可用' };
      }
      score(it); updateCard(it); renderToolbar();
    }
  }

  // ---------- 端侧语义（bge-small-zh）：后台加载，加载失败/超时 → 字面模式 ----------
  const modelDialog = $('#modelDialog');
  const labels = { off: '已关闭端侧模型', idle: '模型尚未加载', loading: '模型加载中', ready: '语义模式已启用', error: '端侧模型未就绪' };
  const reasons = {
    off: '当前页面已关闭语义模式，可以继续使用字面搜索。',
    idle: '点击重新加载，可在本机启用语义印证。',
    loading: '正在下载并校验模型，完成后会自动更新搜索结果。现在即可使用字面搜索。',
    ready: '模型在本机比较断言与来源，回答文本留在浏览器中。',
    error: '当前使用字面搜索。请检查网络后重新加载。',
  };
  let previousState, cacheCheck = 0, modelBusy = false, autoModel = true;
  async function showCache() {
    const seq = ++cacheCheck;
    const size = await W.Embed.cachedBytes();
    if (seq === cacheCheck && modelDialog.open) {
      $('#modelCache').textContent = '已缓存模型数据 · ' + (size ? (size / 1048576).toFixed(1) + ' MiB' : '0 B');
    }
  }
  function modelBar() {
    const engine = W.Embed;
    if (!engine) return;
    const state = engine.state, changed = state !== previousState;
    previousState = st.embed = state;
    const p = engine.progress;
    const pct = state === 'ready' ? 100 : Math.min(99, Math.round(p.loaded / (p.total || 1) * 100));
    const box = $('#model');
    box.hidden = false;
    box.className = 'model' + (state === 'ready' ? ' ok' : state === 'error' ? ' fail' : '');
    $('#modelTxt').textContent = state === 'loading' ? '端侧模型 ' + pct + '% · 字面搜索可用' : labels[state];
    $('#modelBar').style.width = pct + '%';
    if (modelDialog.open) {
      $('#modelStatus').textContent = labels[state] + (state === 'loading' ? ' · ' + pct + '%' : '');
      $('#modelReason').textContent = engine.lastError?.message || reasons[state];
      $('#modelReload').disabled = modelBusy || state === 'loading' || state === 'off';
      $('#modelReset').disabled = modelBusy;
      if (changed) showCache();
    }
    if (changed && state === 'idle' && st.items.length) {
      for (const rec of Object.values(st.ev)) {
        if (rec.lexical) { rec.evidence = rec.lexical; delete rec.lexical; }
        rec.mode = 'lexical';
      }
      scoreAll(); render();
      if (st.phase === 'done') renderPick();
    } else if (changed && st.items.length) renderToolbar();
    if (changed && state === 'ready') refreshSemantic();
  }
  $('#model').addEventListener('click', () => { modelDialog.showModal(); modelBar(); showCache(); });
  $('#modelClose').addEventListener('click', () => modelDialog.close());
  modelDialog.addEventListener('close', () => $('#model').focus());
  $('#modelReload').addEventListener('click', () => { W.Embed.reload(); });
  $('#modelReset').addEventListener('click', async () => {
    autoModel = false; modelBusy = true; modelBar();
    try { await W.Embed.reset(); }
    finally { modelBusy = false; modelBar(); showCache(); $('#modelReload:enabled')?.focus(); }
  });
  W.addEventListener('embedchange', modelBar);
  W.addEventListener('embedcachechange', () => { if (modelDialog.open) showCache(); });
  let semanticRun = null;
  async function refreshSemantic() {
    const token = st.run;
    if (st.phase !== 'done' || semanticRun === token || !W.Embed?.ready()) return;
    semanticRun = token;
    try {
      await applySemantic(token);
      if (token === st.run && W.Embed.ready()) { scoreAll(); render(); renderPick(); }
    } finally { if (semanticRun === token) semanticRun = null; }
  }
  async function applySemantic(token) {
    for (const it of st.items) {
      const rec = st.ev[it.id];
      if (!rec || rec.state !== 'done' || !rec.evidence || rec.mode === 'semantic') continue;
      try {
        const lexical = rec.evidence;
        const ev = { ...lexical, claims: lexical.claims.map(c => ({ ...c, sources: (c.sources || []).map(s => ({ ...s })) })) };
        const pairs = [];
        ev.claims.forEach((c) => (c.sources || []).forEach((s) => pairs.push([c, s])));
        if (!pairs.length) { rec.mode = 'semantic'; continue; }
        const claimTxt = (c) => (it.claims.find((x) => x.id === c.claimId) || {}).text || '';
        const texts = [...new Set(pairs.flatMap(([c, s]) => [claimTxt(c), (s.window || s.snippet || '').slice(0, CFG.windowMax)]))];
        const vecs = await W.Embed.vec(texts);
        if (token !== st.run || !W.Embed.ready()) return;
        const V = new Map(texts.map((t, i) => [t, vecs[i]]));
        const sem = new Map();
        pairs.forEach(([c, s]) => {
          const cs = W.Embed.cos(V.get(claimTxt(c)), V.get((s.window || s.snippet || '').slice(0, CFG.windowMax)));
          sem.set(`${s.url}${c.claimId}`, cs);
          s.sem = cs;
        });
        rec.lexical = lexical;
        rec.evidence = recompute(it, ev, sem);
        rec.mode = 'semantic';
        score(it); updateCard(it);
      } catch (e) { rec.mode = 'lexical'; }
    }
  }
  // 用 shared/corroborate.js 在浏览器重算（候选 = 服务端已筛独立来源，保留簇号与排除列表）
  function recompute(it, ev, sem) {
    if (!W.Corroborate || !has(W.Corroborate, 'corroborate')) return ev;
    const seen = new Map();
    ev.claims.forEach((c) => (c.sources || []).forEach((s) => { if (!seen.has(s.url)) seen.set(s.url, { ...s, text: s.window || s.snippet || '' }); }));
    const cands = [...seen.values()];
    const full = new Map(st.items.map((x) => [x.url, x]));
    const analyze = (t) => { const src = cands.find((c) => c.text === t); const f = src && full.get(src.url); return f ? { score: f.E, parts: f.parts, spans: f.spans } : W.Signals.analyze(t); };
    const out = W.Corroborate.corroborate(it, it.claims, cands, { filterIndependent: (t, c) => ({ kept: c, excluded: [], clusters: [] }), analyze, sem });
    if (!out || !Array.isArray(out.claims) || out.corr < ev.corr) {
      // 语义只能补强：若窗口重算低于服务端（摘录较短），保留服务端字面结果，仅标注语义分
      return { ...ev, corrLexical: ev.corrLexical != null ? ev.corrLexical : ev.corr };
    }
    // 搬运与冲突以服务端全量判定为准（浏览器只拿到命中窗口，不能据此撤销扣分）
    return { ...out, copy: ev.copy, contra: Math.max(out.contra || 0, ev.contra || 0), corrLexical: ev.corrLexical != null ? ev.corrLexical : ev.corr, excluded: ev.excluded, calls: ev.calls, papers: ev.papers, firstSeen: ev.firstSeen };
  }

  // ---------- 渲染：状态 ----------
  function banner(kind, snap) {
    const b = $('#banner');
    if (!kind) { b.hidden = true; return; }
    const T = {
      nocred: ['NO CREDENTIAL · E-503', '服务端未配置知乎开放平台凭证'],
      quota: ['QUOTA EXHAUSTED · E-429', '今日知乎开放平台额度已用完'],
      error: ['LINK DOWN · E-502', '知乎搜索暂时不可用'],
      static: ['STATIC PREVIEW', '这是静态预览版（无后端，不消耗知乎开放平台额度）'],
    }[kind];
    b.hidden = false; b.className = 'banner ' + (snap ? 'snap' : 'err');
    b.innerHTML = `<span class="stamp mono">${snap ? 'OFFLINE SNAPSHOT' : T[0]}</span>
      <span>${esc(T[1])}${snap ? '，以下是<b>离线快照</b>（预热时完整检索与印证，证据可溯源）。' : '。可以先点上方示例问题（离线快照），或去试试「人味自检」。'}</span>
      ${snap ? '' : '<button class="ghost sm" id="retry">重试</button>'}`;
    const r = $('#retry'); if (r) r.onclick = () => run(st.q);
  }
  function renderFailure(kind) {
    const T = { nocred: '凭证未配置', quota: '额度已用完', error: '网络或服务异常', static: '静态预览版只能演示示例问题' }[kind];
    $('#results').innerHTML = `<div class="void"><div class="label mono">FILE NOT FOUND · ${kind.toUpperCase()}</div><h3>${esc(T)}，这个问题暂时无法实时检索</h3><p>6 个示例问题有离线快照，断网也能完整演示。</p></div>`;
  }
  function renderEmpty() {
    $('#toolbar').hidden = true;
    $('#results').innerHTML = `<div class="void"><div class="label mono">0 FILES · EMPTY</div><h3>没有找到相关回答</h3><p>换个更口语、更具体的问法试试，比如“我当时……”“去年……”。</p></div>`;
  }
  const skeleton = () => Array.from({ length: 3 }, (_, i) => `<div class="card skel" aria-hidden="true"><div class="card-head mono"><span>X-${pad(i + 1)}</span><span>LOADING</span></div><div class="card-body"><div class="ring-s"></div><div class="lines"><i></i><i></i><i class="s"></i></div></div></div>`).join('');

  function renderToolbar() {
    const tb = $('#toolbar');
    tb.hidden = false;
    const top5 = (arr) => arr.slice(0, 5).filter(verifiedExp).length;
    const x = top5(sorted('orig')), y = top5(sorted('algo'));
    const pending = st.phase !== 'done';
    const mode = st.embed === 'ready' ? ['sem', '端侧语义模式'] : st.embed === 'loading' ? ['wait', '语义模型加载中'] : ['lex', '字面模式'];
    const src = { live: '实时检索', snapshot: '离线快照', mock: '模拟数据' }[st.source];
    tb.innerHTML = `
      <div class="seg" role="group" aria-label="排序">${SORTS.map(([k, l, m]) => `<button data-sort="${k}" aria-pressed="${st.sort === k}" class="${st.sort === k ? 'on' : ''}"><span>${l}</span><span class="mono">${m}</span></button>`).join('')}</div>
      <div class="cmp"><span class="label mono">排序对比</span><span>前 5 条中的印证亲历 <b>${x}</b><i class="arrow">→</i><b class="up">${y}</b>${pending ? '<em class="mono">核对中…</em>' : ''}</span></div>
      <div class="tags"><span class="tag mono ${mode[0]}">${mode[1]}</span><span class="tag mono">${src}</span><span class="tag mono">${st.items.length} 条回答</span></div>`;
    $$('.seg button', tb).forEach((b) => b.addEventListener('click', () => { st.sort = b.dataset.sort; render(); }));
  }

  function render() {
    renderToolbar();
    const list = sorted();
    $('#results').innerHTML = list.map((it, i) => card(it, i)).join('') +
      '<p class="fine mono">BASED ON OPEN-PLATFORM EXCERPTS · 未印证 ≠ 假 · 印证的是经历与可核对细节，不证明作者身份</p>';
    if (st.sort === 'human' && list.every((x) => x.H.status !== 'ok')) KS.set('idle', '真人评价还不够，每条至少 3 人评价后才排序。你可以先投出有理由的一票。');
    else if (st.phase === 'search') KS.set('sniff', `闻到 <b>${st.items.length}</b> 条内容，正在挑最像亲历的……`);
  }

  // ---------- 渲染：卡片 ----------
  function ring(it) {
    const s = it.s, R = 26, C = 2 * Math.PI * R;
    const pt = (id) => ((s.parts.find((p) => p.id === id) || {}).pts || 0);
    const corr = Math.max(0, pt('corr')), lost = -(pt('contra') + pt('copy'));
    const segs = [['exp', Math.max(0, s.total - corr)], ['cor', Math.min(corr, s.total)], ['con', lost], ['tpl', it.tpl]];
    let off = 0;
    const arcs = segs.map(([k, v]) => {
      v = Math.max(0, Math.min(v, 100 - off));
      const len = (v / 100) * C, a = `<circle class="seg-${k}" r="${R}" cx="32" cy="32" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off / 100 * C}"/>`;
      off += v; return v ? a : '';
    }).join('');
    const tip = `亲历 ${Math.round(segs[0][1])} · 印证 +${r1(corr)} · 冲突/搬运 −${r1(lost)} · 模板 −${it.tpl}`;
    return `<div class="ring" title="${tip}"><svg viewBox="0 0 64 64" aria-hidden="true"><circle class="track" r="${R}" cx="32" cy="32"/>${arcs}</svg><b>${Math.round(s.total)}</b><span class="mono">VERITAS</span></div>`;
  }
  function badges(it) {
    const rec = st.ev[it.id];
    const out = (it.s.badges || []).map((b) => `<span class="badge b-${esc(b.id)}">${esc(b.label)}</span>`);
    if (rec && rec.state === 'done' && !(rec.evidence.independentCount > 0)) out.push('<span class="badge b-none">未找到印证</span>');
    if (it.E >= CFG.expMin) out.unshift('<span class="badge b-exp">亲历</span>');
    return out.join('');
  }
  function textHtml(it) {
    const text = it.text || '';
    const ev = st.ev[it.id] && st.ev[it.id].evidence;
    const stat = (cid) => { const c = ev && ev.claims.find((x) => x.claimId === cid); return c ? c.status : ''; };
    const claims = (it.claims || []).filter((c) => c.end > c.start && text.slice(c.start, c.end) === c.text).sort((a, b) => a.start - b.start);
    const hl = (a, b) => {
      const seg = text.slice(a, b);
      if (!W.Signals) return esc(seg);
      const spans = (it.spans || []).filter((s) => s.start >= a && s.end <= b).map((s) => ({ ...s, start: s.start - a, end: s.end - a }));
      return W.Signals.highlight(seg, spans);
    };
    let pos = 0, out = '';
    claims.forEach((c) => {
      if (c.start < pos) return;
      out += hl(pos, c.start) + `<mark class="claim ${stat(c.id)}" id="cl-${esc(it.id)}-${esc(c.id)}" title="断言 ${esc(c.id)} · ${c.type === 'fact' ? '事实型' : '亲历型'}">${hl(c.start, c.end)}</mark>`;
      pos = c.end;
    });
    return out + hl(pos, text.length);
  }
  function why(it) {
    const s = it.s, rec = st.ev[it.id];
    const ev = rec && rec.evidence;
    const signals = (it.parts || []).filter((p) => p.contrib).slice(0, 6).map((p) => `<span class="sgc ${p.contrib > 0 ? 'pos' : 'neg'}">${esc(p.label)} ${p.contrib > 0 ? '+' : ''}${p.contrib}</span>`).join('');
    const go = (p) => {
      if (p.id === 'E') return `<button class="jump" data-jump="sig">原文高亮 ↧</button>`;
      if ((p.id === 'corr' || p.id === 'contra' || p.id === 'copy') && ev) return `<button class="jump" data-jump="drawer">证据档案 ↗</button>`;
      return '';
    };
    const rows = s.parts.map((p) => `<tr class="${p.pts < 0 ? 'neg' : p.pts > 0 ? 'pos' : ''}"><td>${esc(p.label)}</td><td class="num mono">${p.pts > 0 ? '+' : ''}${r1(p.pts)}</td><td class="num mono dim">${p.max ? '/' + p.max : '—'}</td><td class="rsn">${esc(p.reason || '')}${p.id === 'E' && signals ? `<div class="sigs">${signals}</div>` : ''}</td><td>${go(p)}</td></tr>`).join('');
    const mode = rec && rec.mode === 'semantic' ? '端侧语义模式' : '字面模式';
    return `<div class="why-panel">
      <div class="label mono">SCORE BREAKDOWN · Σ = ${r1(s.total)}</div>
      <table>${rows}<tr class="sum"><td>合计</td><td class="num mono">${r1(s.total)}</td><td class="num mono dim">/100</td><td class="rsn">各项之和 = 总分（限定 0–100）</td><td></td></tr></table>
      <div class="model-pts"><span class="mono">MODEL CONTRIBUTION</span> 模型贡献 <b>${r1(s.modelPts || 0)}</b> / 20 <span class="dim">· ${mode}${!ev ? ' · 尚未交叉印证（仅 Top-3 实时印证）' : ''}</span></div>
    </div>`;
  }
  function voteBox(it) {
    const R = W.Votes ? W.Votes.REASONS : [];
    const my = W.Votes && W.Votes.mine(it.url);
    const H = it.H;
    const chip = (r) => `<label class="vchip ${r.stance}"><input type="radio" name="v-${esc(it.id)}" value="${r.id}" ${my && my.reason === r.id ? 'checked' : ''}/><span>${r.label}</span></label>`;
    const quote = st.sel[it.id] || (my && my.quotes && my.quotes[0]) || '';
    return `<div class="vote" id="vote-${esc(it.id)}" role="region" aria-label="有理由评价">
      <div class="vote-head"><div><span class="label mono">REASONED VOTE</span><strong>有理由赞同 / 反对</strong></div>
        <button type="button" class="vote-close x" aria-label="关闭评价">×</button></div>
      <div class="vrow"><span class="vk up">赞同</span>${R.filter((r) => r.stance === 'up').map(chip).join('')}</div>
      <div class="vrow"><span class="vk down">反对</span>${R.filter((r) => r.stance === 'down').map(chip).join('')}</div>
      <div class="vquote ${quote ? 'has' : ''}"><span class="mono">QUOTE</span><span class="qt">${quote ? '“' + esc(quote) + '”' : '在上方原文中选中文字，自动带入划线'}</span>${quote ? '<button class="qx" aria-label="清除划线">×</button>' : ''}</div>
      <div class="vrow2"><input class="vcomment" aria-label="评价理由（可选）" maxlength="140" placeholder="一句理由（可选）" value="${esc((my && my.comment) || '')}"/><button class="primary vsubmit">${my ? '更新评价' : '提交'}</button></div>
      <div class="vfoot"><span>真人分 <b>${H.status === 'ok' ? H.score : '待更多评价'}</b>${H.status === 'ok' ? '' : ` <span class="dim">（${H.n || 0}/3 人）</span>`}</span><span class="vmsg dim">${my ? '已保存在本机' : '与算法分分开展示、分开排序'}</span></div>
    </div>`;
  }
  function card(it, i) {
    const rec = st.ev[it.id] || {};
    const ev = rec.evidence;
    const state = rec.state === 'loading' ? ['verifying', '正在核对…'] : rec.state === 'done' ? ['verified', rec.mode === 'semantic' ? '已核对 · 语义' : '已核对 · 字面'] : rec.state === 'error' ? ['vfail', esc(rec.error)] : ['', '亲历信号'];
    const date = it.editTime ? new Date(it.editTime * (it.editTime < 1e12 ? 1000 : 1)).toISOString().slice(0, 10) : '';
    const range = ev && ev.claims.map((c) => c.range && (c.range.text || c.range.label)).find(Boolean);
    const open = st.open[it.id] || {};
    const author = it.author || '匿名作者';
    const kind = it.engine === 'global' ? '全网来源' : /^article$/i.test(it.contentType) ? '知乎专栏作者' : '知乎答主';
    const commentCount = it.commentCount ?? it.comments;
    const hasComments = Number.isInteger(commentCount) && commentCount >= 0;
    return `<article class="card ${state[0]} ${open.why ? 'why-open' : ''} ${open.vote ? 'vote-open' : ''} ${open.more ? 'more-open' : ''}" data-id="${esc(it.id)}">
      <div class="card-body">
        <div class="byline">
          <span class="avatar" aria-hidden="true">${esc(Array.from(author)[0])}</span>
          <div class="attribution"><strong>${esc(author)}</strong><span>${kind}${date ? ' · ' + date : ''}</span></div>
          <div class="file-id mono">X-${pad(it.rank + 1)}<span class="st">${state[1]}</span></div>
        </div>
        <div class="answer-head"><div><h3>${esc(it.title)}</h3><div class="badges">${badges(it)}</div></div>${ring(it)}</div>
        <div class="meta">原始第 ${it.rank + 1}${it.rel < 0.25 ? ' · <span class="off">与问题相关度较低</span>' : ''}${st.sort !== 'algo' ? ` · 算法第 ${sorted('algo').indexOf(it) + 1}` : ''}</div>
        <div class="text" lang="zh">${textHtml(it)}</div>
        <button class="more" aria-expanded="${!!open.more}">${open.more ? '收起 ∧' : '阅读全文 ∨'}</button>
        ${range ? `<div class="range"><span class="mono">经验区间</span>${esc(range)}</div>` : ''}
        <div class="actions">
          <a class="agree" href="${esc(it.url)}" target="_blank" rel="noopener" title="在原文查看赞同"><span aria-hidden="true">▲</span> 赞同 ${esc(it.votes ?? '—')}</a>
          <a class="comments" href="${esc(it.url)}" target="_blank" rel="noopener" title="${hasComments ? '到原文查看评论' : '平台未提供评论数，可到原文查看'}">评论 ${hasComments ? commentCount : '—'}</a>
          <a class="zh" href="${esc(it.url)}" target="_blank" rel="noopener">${it.engine === 'global' ? '打开来源' : '去知乎读原文'} ↗</a>
          <button class="why" aria-expanded="${!!open.why}">为什么是 ${Math.round(it.s.total)} 分</button>
          ${ev ? '<button class="ev-open">证据档案</button>' : ''}
          <button class="vote-open" aria-controls="vote-${esc(it.id)}" aria-expanded="${!!open.vote}">有理由赞同 / 反对</button>
        </div>
        <div class="vote-anchor">${voteBox(it)}</div>
        ${why(it)}
      </div>
    </article>`;
  }
  function updateCard(it) {
    const el = $(`.card[data-id="${CSS.escape(it.id)}"]`);
    if (!el) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = card(it, 0);
    el.replaceWith(tmp.firstElementChild);
  }

  // 卡片交互（事件委托）
  $('#results').addEventListener('click', (e) => {
    const cardEl = e.target.closest('.card'); if (!cardEl || cardEl.classList.contains('skel')) return;
    const id = cardEl.dataset.id, it = st.items.find((x) => x.id === id);
    const o = (st.open[id] = st.open[id] || {});
    const t = e.target.closest('button, input, label') || e.target;
    if (t.matches('.why')) { o.why = !o.why; cardEl.classList.toggle('why-open', o.why); t.setAttribute('aria-expanded', o.why); }
    else if (t.matches('.more')) { o.more = !o.more; cardEl.classList.toggle('more-open', o.more); t.setAttribute('aria-expanded', o.more); t.textContent = o.more ? '收起 ∧' : '阅读全文 ∨'; }
    else if (t.matches('.vote-open, .vote-close')) { o.vote = !o.vote; cardEl.classList.toggle('vote-open', o.vote); $('.actions .vote-open', cardEl).setAttribute('aria-expanded', o.vote); }
    else if (t.matches('.ev-open') || t.matches('[data-jump="drawer"]')) openDrawer(it);
    else if (t.matches('[data-jump="sig"]')) { o.more = true; cardEl.classList.add('more-open'); $('.more', cardEl).setAttribute('aria-expanded', 'true'); $('.more', cardEl).textContent = '收起 ∧'; const m = $('mark.claim, mark.sig', cardEl); if (m) flash(m); }
    else if (t.matches('.qx')) { st.sel[id] = ''; delete st.sel[id]; refreshQuote(cardEl, ''); }
    else if (t.matches('.vsubmit')) submitVote(it, cardEl);
  });
  function flash(el) { el.scrollIntoView({ behavior: smooth(), block: 'center' }); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
  const smooth = () => (W.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

  // 划线：在卡片原文中选中文字自动带入
  document.addEventListener('selectionchange', () => {
    const sel = W.getSelection(); if (!sel || sel.isCollapsed) return;
    const node = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
    const textEl = node && node.closest('.card .text'); if (!textEl) return;
    const cardEl = textEl.closest('.card'); const q = sel.toString().replace(/\s+/g, ' ').trim().slice(0, 120);
    if (q.length < 2) return;
    st.sel[cardEl.dataset.id] = q; refreshQuote(cardEl, q);
  });
  function refreshQuote(cardEl, q) {
    const box = $('.vquote', cardEl); if (!box) return;
    box.classList.toggle('has', !!q);
    box.innerHTML = `<span class="mono">QUOTE</span><span class="qt">${q ? '“' + esc(q) + '”' : '在上方原文中选中文字，自动带入划线'}</span>${q ? '<button class="qx" aria-label="清除划线">×</button>' : ''}`;
  }

  // ---------- 投票 ----------
  async function submitVote(it, cardEl) {
    const msg = $('.vmsg', cardEl);
    if (!W.Votes) { msg.textContent = '投票模块未加载'; return; }
    const r = $(`input[name="v-${CSS.escape(it.id)}"]:checked`, cardEl);
    if (!r) { msg.textContent = '请先选择一个理由'; msg.classList.add('warn'); return; }
    if (!W.Votes.privacyAccepted()) { const ok = await askPrivacy(); if (!ok) return; W.Votes.acceptPrivacy(); }
    const quote = st.sel[it.id] || '';
    const res = await W.Votes.submit({ url: it.url, reason: r.value, quotes: quote ? [quote] : [], comment: $('.vcomment', cardEl).value }, { sync: !MOCK });
    score(it); updateCard(it);
    const el = $(`.card[data-id="${CSS.escape(it.id)}"] .vmsg`);
    if (el) el.textContent = res.synced ? '已保存，并同步到服务器' : '已保存在本机（服务器同步稍后）';
    if (st.sort === 'human') render();
  }
  function askPrivacy() {
    const d = $('#privacy');
    return new Promise((resolve) => {
      const done = (v) => { d.close(); $('#pvOk').onclick = $('#pvCancel').onclick = null; resolve(v); };
      $('#pvOk').onclick = () => done(true);
      $('#pvCancel').onclick = () => done(false);
      d.oncancel = () => done(false);
      if (has(d, 'showModal')) d.showModal(); else resolve(W.confirm('评价保存在本机，并尽力匿名同步到服务器。同意并提交？'));
    });
  }

  // ---------- 证据抽屉 ----------
  function openDrawer(it) {
    const rec = st.ev[it.id]; if (!rec || !rec.evidence) return;
    const ev = rec.evidence, ex = st.extras[it.id] || {};
    $('#drawerNo').textContent = `ACCESS FILE · X-${pad(it.rank + 1)} · ${rec.mode === 'semantic' ? 'SEMANTIC' : 'LEXICAL'}`;
    $('#drawerTitle').textContent = it.title;
    const date = (t) => (t ? new Date(t * (t < 1e12 ? 1000 : 1)).toISOString().slice(0, 10) : '');
    const mark = (w, matched) => {
      let h = esc(String(w || '').slice(0, CFG.windowMax));
      (matched || []).map((m) => (typeof m === 'string' ? m : m.v)).filter((v) => v && v.length >= 1).sort((a, b) => b.length - a.length)
        .forEach((v) => { const ev2 = esc(v); h = h.split(ev2).join(`<b>${ev2}</b>`); });
      return h;
    };
    const src = (s) => {
      const zh = /zhihu\.com$/.test(s.host || '') || s.engine === 'pool' || s.engine === 'zhihu';
      return `<li class="src">
        <div class="src-h"><span class="eng e-${esc(s.engine)}">${ENGINE[s.engine] || '全网'}</span><span class="host mono">${esc(s.host || '')}</span><span>${esc(s.author || '')}</span><span class="mono dim">${date(s.editTime)}</span></div>
        <div class="win">${mark(s.window || s.snippet, s.matched)}</div>
        <div class="src-f mono"><span>SUP ${(+s.support || 0).toFixed(2)}</span>${typeof s.sem === 'number' ? `<span>SEM ${s.sem.toFixed(2)}</span>` : ''}<span>Q ${(+s.quality || 0).toFixed(2)}</span><span>CLUSTER ${esc(s.clusterId)}</span><a class="${zh ? 'zh' : ''}" href="${esc(s.url)}" target="_blank" rel="noopener">${zh ? '去知乎读原文' : '打开来源'} ↗</a></div>
      </li>`;
    };
    const claims = ev.claims.map((c, i) => {
      const cl = it.claims.find((x) => x.id === c.claimId) || {};
      const groups = new Map();
      (c.sources || []).forEach((s) => { const k = String(s.clusterId); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); });
      const srcHtml = [...groups.values()].map((g) => g.length > 1 ? `<li class="cluster"><div class="cl-h mono">CLUSTER · 同源 ${g.length} 篇合并为 1 个来源</div><ul>${g.map(src).join('')}</ul></li>` : src(g[0])).join('');
      return `<section class="ev">
        <div class="ev-h mono"><span>EVIDENCE · EV-${pad(i + 1)} · ${cl.type === 'fact' ? 'FACT' : 'EXPERIENCE'}${cl.checkability != null ? ' · CHECK ' + (+cl.checkability).toFixed(2) : ''}</span><span class="s-${esc(c.status)}">${STATUS[c.status] || c.status} · S ${(+c.S || 0).toFixed(2)}</span></div>
        <blockquote>${esc(cl.text || '')}</blockquote>
        ${c.range ? `<div class="range"><span class="mono">RANGE</span>${esc(c.range.text || c.range.label || '')}</div>` : ''}
        ${srcHtml ? `<div class="link mono">CLAIM ⇄ SOURCES · ${groups.size} 个独立来源</div><ul class="srcs">${srcHtml}</ul>` : '<p class="dim small">没有找到独立来源讲过这件事。未印证 ≠ 假。</p>'}
      </section>`;
    }).join('');
    const excl = (ev.excluded || []).map((e) => `<li><span class="why-x mono">${esc(EXCLUDE[e.reason] || e.reason)}</span><span class="t">${esc(e.title || e.url)}</span><span class="dim">${esc(e.author || e.host || '')}${e.note ? ' · ' + esc(e.note) : ''}</span></li>`).join('');
    const papers = (ex.papers || ev.papers || []).map((p) => `<li><span class="eng e-openalex">论文</span>${esc(p.title)} <span class="dim mono">${esc(p.year || '')}</span>${p.doi ? ` <a href="https://doi.org/${esc(String(p.doi).replace(/^https?:\/\/doi\.org\//, ''))}" target="_blank" rel="noopener">DOI ↗</a>` : ''}</li>`).join('');
    const fs = ex.firstSeen || ev.firstSeen;
    $('#drawerBody').innerHTML = `
      <div class="ev-sum"><div><b>${ev.independentCount || 0}</b><span>独立来源</span></div><div><b>${(+ev.corr || 0).toFixed(2)}</b><span>印证系数</span></div><div><b>${(+ev.contra || 0).toFixed(2)}</b><span>冲突系数</span></div><div><b>${(ev.excluded || []).length}</b><span>已排除</span></div></div>
      ${claims || '<p class="dim">没有抽到可核对的断言。</p>'}
      ${excl ? `<section class="excl"><div class="ev-h mono"><span>EXCLUDED · 已排除</span><span>不计入独立来源</span></div><ul>${excl}</ul></section>` : ''}
      ${papers || fs ? `<section class="extras"><div class="ev-h mono"><span>PAPERS &amp; SNAPSHOTS</span><span>仅供参考，不加分</span></div><ul>${papers}${fs ? `<li><span class="eng e-wayback">快照</span>最早快照 ${esc(fs.ts || '')} <a href="${esc(fs.url)}" target="_blank" rel="noopener">↗</a></li>` : ''}</ul></section>` : ''}
      <p class="fine mono">命中窗口 ≤120 字 · 基于开放平台摘录 · 未印证 ≠ 假 · 不证明作者身份</p>`;
    const d = $('#drawer'); d.classList.add('open'); d.setAttribute('aria-hidden', 'false'); $('#scrim').hidden = false;
    $('#drawerClose').focus({ preventScroll: true });
  }
  function closeDrawer() { const d = $('#drawer'); d.classList.remove('open'); d.setAttribute('aria-hidden', 'true'); $('#scrim').hidden = true; }
  $('#drawerClose').addEventListener('click', closeDrawer);
  $('#scrim').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });

  // ---------- “看山闻到”推荐卡 ----------
  function renderPick() {
    const best = sorted('algo').find((x) => st.ev[x.id] && st.ev[x.id].evidence && st.ev[x.id].evidence.independentCount > 0);
    const box = $('#pick');
    if (!best) { box.hidden = true; KS.set('land', '核对完了。这次没找到被独立来源印证的说法——<b>未印证 ≠ 假</b>，可以看看亲历信号最强的几条。'); return; }
    const ev = st.ev[best.id].evidence, n = ev.independentCount;
    const c = ev.claims.find((x) => x.status === 'corroborated') || ev.claims[0];
    const cl = best.claims.find((x) => x.id === (c && c.claimId)) || {};
    const hosts = [...new Set(ev.claims.flatMap((x) => (x.sources || []).map((s) => s.author || s.host)))].slice(0, 4);
    box.hidden = false;
    box.innerHTML = `<div class="pick-k"><strong>看山闻到</strong><span class="mono">PICK / X-${pad(best.rank + 1)}</span></div>
      <div class="pick-b">
        <div class="pick-score"><b>${Math.round(best.s.total)}</b><span class="mono">/ 100</span></div>
        <div class="pick-m">
          <h3>${esc(best.title)}</h3>
          <p><b>${n}</b> 个独立来源提供印证${hosts.length ? `<span class="pick-hosts">${hosts.map(esc).join('、')}</span>` : ''}</p>
          ${cl.text ? `<blockquote>${esc(cl.text)}</blockquote>` : ''}
          <div class="actions"><button class="primary" id="pickGo">看这条回答</button><button class="ghost" id="pickEv">证据档案</button></div>
        </div>
      </div>`;
    $('#pickGo').onclick = () => { const el = $(`.card[data-id="${CSS.escape(best.id)}"]`); if (el) flash(el); };
    $('#pickEv').onclick = () => openDrawer(best);
    KS.set('land', `闻到了！<b>${esc(best.author)}</b> 的回答中，有细节得到 <b>${n}</b> 个独立来源印证。`);
    KS.flyTo(box);
  }

  // ---------- 原理页（常量直接读 Score.CONST） ----------
  function renderAbout() {
    const C = (W.Score && W.Score.CONST) || null;
    const CC = (W.Corroborate && W.Corroborate.CONST) || {};
    const v = (x, d) => (x == null ? d : x);
    const k = C || { wCorr: 15, wContra: 12, wCopy: 10, llmMax: 5, modelPtsMax: 20, rankTotal: 0.7, rankRel: 30, noisyOr: 0.6, semMid: 0.62, semSpan: 0.3, supportThreshold: 0.6, badge: { knowledgeT: 75, knowledgeN: 2, knowledgeContra: 0.3, doubtContra: 0.5 }, human: { minVoters: 3, wSolid: 2, wLogic: 1, wAgree: 1, wFake: -2, wFallacy: -1, wOppose: -1 } };
    const b = k.badge || {}, h = k.human || {};
    const CRIT = [
      ['具体', 'SPECIFIC', '人、时、地、事、果：讲得出自己做过什么、什么时候、在哪里、结果如何。'],
      ['可核对', 'CHECKABLE', '口岸、医院、年份、价格、时长——别人可以去核实的锚点。'],
      ['被印证', 'CORROBORATED', '别的独立作者在别处讲过同样的事；同作者、转载、通稿只算一个来源。'],
      ['不冲突', 'CONSISTENT', '与可靠来源对得上；只有数字或年份明显冲突时才标“存疑”。'],
      ['非搬运', 'ORIGINAL', '不是抄来洗过的：5 字 shingle Jaccard 与最长公共子串识别转载。'],
    ];
    const REFS = [
      ['FActScore', 'Min et al., 2023', '把长文拆成原子断言逐条核对'],
      ['SAFE', 'Wei et al., 2024', '断言 → 检索 → 核对的自动事实性评估'],
      ['FEVER', 'Thorne et al., 2018', '断言 + 证据句的事实核查数据集'],
      ['GLTR', 'Gehrmann et al., 2019', 'AI 文本统计检测——以及它为何可被改写绕过'],
      ['Shingling', 'Broder, 1997', '文档相似与转载识别'],
      ['Noisy-OR', 'Pearl, 1988', '多个独立来源的证据聚合'],
      ['Community Notes', 'Wojcik et al., 2022', '桥接算法：跨阵营都认可才算数'],
      ['A Plan for Spam', 'Paul Graham, 2002', '可解释的规则 + 统计过滤营销'],
      ['Jev / System-One', 'TypeSafe, 2026', '只做类型化判断、不生成文本的决策模型'],
    ];
    $('#aboutBody').innerHTML = `
      <div class="label mono">METHOD FILE · M-001</div>
      <h2>一个回答的真实度，是怎么算出来的？</h2>
      <p class="lead">从回答里提取具体的亲历细节，再去独立来源核对。你可以沿着每一项分数，查到对应的原文与证据。</p>
      <h3><span class="mono">01</span> 五条标准</h3>
      <div class="crit">${CRIT.map((c, i) => `<div><span class="mono">C-${pad(i + 1, 2)} · ${c[1]}</span><b>${c[0]}</b><p>${c[2]}</p></div>`).join('')}</div>
      <h3><span class="mono">02</span> 公式与常量 ${C ? '<span class="tag mono sem">LIVE · shared/score.js</span>' : '<span class="tag mono">FALLBACK</span>'}</h3>
      <pre class="formula mono">u_k  = max_{s∈簇k} sup(c,s)·q(s)
S_c  = 1 − Π_k (1 − ${v(k.noisyOr, 0.6)}·u_k)                 <i>// Noisy-OR：1 个强源≈${v(k.noisyOr, 0.6)}</i>
Corr = 0.7·max_c S_c + 0.3·mean_c S_c
sup  = max(support, 0.5·support + 0.5·semN)      <i>// 仅当字面 support ≥ 0.35 时语义才可补强</i>
semN = clamp((cos − ${k.semMid}) / ${k.semSpan}, 0, 1)
T    = clamp(E + ${k.wCorr}·Corr − ${k.wContra}·Contra − ${k.wCopy}·Copy + L, 0, 100)   <i>// L ∈ [−${k.llmMax}, +${k.llmMax}]</i>
R    = ${k.rankTotal}·T + ${k.rankRel}·rel                             <i>// rel：与问题相关度，防跑题</i>
H    = ${h.wSolid}·证据扎实 + ${h.wLogic}·逻辑缜密 + ${h.wAgree}·认同 − ${-h.wFake}·证据不实 − ${-h.wFallacy}·逻辑谬误 − ${-h.wOppose}·反对   <i>// <${h.minVoters} 人：待更多评价</i></pre>
      <table class="consts"><thead><tr><th>常量</th><th>值</th><th>含义</th></tr></thead><tbody>
        <tr><td class="mono">supportThreshold</td><td class="mono">${v(CC.supportThreshold, k.supportThreshold)}</td><td>sup 达到该值才算“支持”</td></tr>
        <tr><td class="mono">authorityQ</td><td class="mono">${CC.authorityQ ? Object.entries(CC.authorityQ).map(([a, q]) => `${a}→${q}`).join(' ') : '1→0.3 2→0.6 3→0.85 4→1.0'}</td><td>全网来源按权威等级的质量 q；知乎 q = 0.4 + 0.6·E/100</td></tr>
        <tr><td class="mono">marketingDamp</td><td class="mono">${v(CC.marketingDamp, 0.5)}</td><td>营销/模板重的来源质量 ×</td></tr>
        <tr><td class="mono">badge.knowledge</td><td class="mono">T≥${b.knowledgeT} · N≥${b.knowledgeN} · Contra&lt;${b.knowledgeContra}</td><td>“真知识”徽章（且无搬运、证据不实 ≤ 证据扎实）</td></tr>
        <tr><td class="mono">badge.doubt</td><td class="mono">Contra≥${b.doubtContra}</td><td>“存疑”徽章，并排展示双方原文</td></tr>
        <tr><td class="mono">modelPtsMax</td><td class="mono">${k.modelPtsMax}</td><td>模型对总分的影响上限（分）</td></tr>
      </tbody></table>
      <h3><span class="mono">03</span> 模型做什么，不做什么</h3>
      <div class="roles">
        <div><span class="mono">ON-DEVICE · bge-small-zh</span><b>端侧语义印证</b><p>只判断“断言与来源窗口是不是在说同一件事”，只影响印证子项；在你的浏览器里运行，回答文本不外发。加载失败自动回退字面模式。</p></div>
        <div><span class="mono">SYSTEM-ONE · LATER</span><b>类型化决策</b><p>只回答固定选项的小问题（亲历/转述/常识/广告），不生成文本，影响 ≤ ±${k.llmMax} 分。后续可替换为 Jev API 或端侧开源复刻。</p></div>
        <div><span class="mono">CAP · ${k.modelPtsMax}/100</span><b>模型贡献上限</b><p>总分由公开公式算出；模型合计影响 ≤ ${k.modelPtsMax} 分，每张卡片都标注“模型贡献 x/20”。</p></div>
      </div>
      <h3><span class="mono">04</span> 先例与论文</h3>
      <ol class="refs">${REFS.map((r) => `<li><b>${r[0]}</b><span class="mono">${r[1]}</span><span>${r[2]}</span></li>`).join('')}</ol>
      <h3><span class="mono">05</span> 边界声明</h3>
      <ul class="limits"><li><b>未印证 ≠ 假。</b>只有冲突才标“存疑”。</li><li>印证的是这类经历和可核对的细节，<b>不证明作者本人身份</b>。</li><li>只基于知乎开放平台返回的摘录（约 1000 字），命中窗口 ≤120 字并链接原文。</li><li>真人分与算法分分开展示、分开排序。</li></ul>
      <h3><span class="mono">06</span> 亲历信号表</h3>
      <div class="sig-table">${W.Signals ? `<table><tbody>${W.Signals.SIGNALS.map((s) => `<tr class="${s.kind === '+' ? 'pos' : 'neg'}"><td>${esc(s.label)}</td><td class="mono">${s.kind}${s.w}</td><td class="dim">${esc(s.tip || '营销、导流类表述')}</td></tr>`).join('')}</tbody></table>` : ''}</div>`;
  }

  // ---------- 人味自检（沿用 v1） ----------
  const draft = $('#draft');
  const BAD = '首先，考研二战是否值得，因人而异，需要具体情况具体分析。其次，很多人认为二战压力很大，但一般来说，只要方法得当就能成功。此外，值得注意的是，随着考研人数的不断增加，竞争也越来越激烈。综上所述，建议大家结合自身情况做出选择。希望以上内容对你有帮助！';
  const GOOD = '我是 2022 年二战上岸的。一战考了 338，差国家线 7 分，当时在学校门口租了个 800 块一个月的单间。一开始觉得只是运气差，后来复盘才发现，专业课真题我只刷了一遍。二战那年我每天 7 点到图书馆，硬着头皮把 10 年真题刷了三遍。最后考了 381，现在在南京读研二。说实话不后悔，但那一年的孤独感真的很难熬。';
  $('#tryBad').addEventListener('click', () => { draft.value = BAD; selfCheck(); });
  $('#tryGood').addEventListener('click', () => { draft.value = GOOD; selfCheck(); });
  draft.addEventListener('input', selfCheck);
  function selfCheck() {
    const t = draft.value.trim(), out = $('#selfOut');
    if (!t || !W.Signals) { out.innerHTML = '<div class="empty"><b>亲历雷达</b><span>输入草稿后，在这里查看逐句标注。</span></div>'; return; }
    const { analyze, highlight, SIGNALS } = W.Signals;
    const a = analyze(t);
    const pos = SIGNALS.filter((s) => s.kind === '+');
    const radar = radarSvg(pos.map((s) => { const p = a.parts.find((x) => x.id === s.id); return { label: s.label, v: p ? Math.min(1, 0.35 + 0.65 * (p.count - 1) / Math.max(1, s.cap - 1)) : 0 }; }));
    const negs = a.parts.filter((p) => p.kind === '-' && p.count);
    const tipOf = (id) => (SIGNALS.find((s) => s.id === id) || {}).tip;
    out.innerHTML = `
      <div class="self-head"><div class="ring sm"><svg viewBox="0 0 64 64"><circle class="track" r="26" cx="32" cy="32"/><circle class="seg-exp" r="26" cx="32" cy="32" stroke-dasharray="${a.score / 100 * 163.4} 999"/></svg><b>${a.score}</b><span class="mono">HUMAN</span></div>
      <div><div class="label mono">RESULT · ${a.score >= CFG.expMin ? 'FIRST-HAND' : 'GENERIC'}</div><b>人味（亲历度）${a.score}</b><br/><span class="dim">${a.score >= CFG.expMin ? '读者能感受到你真的经历过。' : '更像经验总结。补一些只有你知道的细节吧。'}</span></div></div>
      ${radar}
      ${a.missing.length ? `<h4 class="mono">ADD · 可以补充</h4><ul class="tips">${a.missing.map((s) => `<li>${esc(s.tip)}</li>`).join('')}</ul>` : ''}
      ${negs.length ? `<h4 class="mono">CUT · 可以删改</h4><ul class="tips neg">${negs.map((p) => `<li>${esc(p.label)}：${(p.examples || []).map((x) => `“${esc(x)}”`).join(' ')}${tipOf(p.id) ? `<br/><span class="dim">${esc(tipOf(p.id))}</span>` : ''}</li>`).join('')}</ul>` : ''}
      <h4 class="mono">ANNOTATED · 逐句标注</h4><div class="text">${highlight(t, a.spans)}</div>`;
  }
  function radarSvg(axes) {
    const N = axes.length, R = 78, cx = 130, cy = 108;
    const pt = (i, r) => { const g = -Math.PI / 2 + (i * 2 * Math.PI) / N; return [cx + r * Math.cos(g), cy + r * Math.sin(g)]; };
    const grid = [0.33, 0.66, 1].map((kk) => `<polygon points="${axes.map((_, i) => pt(i, R * kk).join(',')).join(' ')}" class="g"/>`).join('');
    const spokes = axes.map((_, i) => `<line x1="${cx}" y1="${cy}" x2="${pt(i, R)[0]}" y2="${pt(i, R)[1]}" class="g"/>`).join('');
    const shape = `<polygon points="${axes.map((x, i) => pt(i, R * Math.max(0.04, x.v)).join(',')).join(' ')}" class="s"/>`;
    const labels = axes.map((x, i) => { const [lx, ly] = pt(i, R + 17); return `<text x="${lx}" y="${ly}" text-anchor="middle" dominant-baseline="middle">${esc(x.label.replace('具体', ''))}</text>`; }).join('');
    return `<svg class="radar" viewBox="0 0 260 216" role="img" aria-label="人味雷达图">${grid}${spokes}${shape}${labels}</svg>`;
  }

  // ---------- 启动 ----------
  for (const img of document.images) {
    let retries = 0;
    function retry() {
      if (retries >= 8) return;
      const src = img.src;
      setTimeout(() => {
        if (img.src !== src || img.naturalWidth) return;
        const next = new URL(src);
        next.searchParams.set('r', ++retries);
        img.src = next.href;
      }, Math.min(6000, 400 * 2 ** retries + Math.random() * 250));
    }
    img.addEventListener('error', retry);
    if (img.complete && !img.naturalWidth && img.src) retry();
  }
  if (W.Votes) W.Votes.cid();
  sys(MOCK ? 'SYSTEM · MOCK' : 'SYSTEM · READY');
  const q0 = PARAMS.get('q');
  const tab0 = PARAMS.get('tab');
  if (tab0) showTab(tab0);
  if (q0) { $('#q').value = q0; run(q0); }
  modelBar();
  // The dynamic bundle can execute on either side of window.load.
  function backgroundModel() {
    const start = () => { if (autoModel && W.Embed?.state === 'idle') W.Embed.load(); };
    if (W.requestIdleCallback) W.requestIdleCallback(start, { timeout: 1500 });
    else setTimeout(start, 0);
  }
  if (document.readyState === 'complete') backgroundModel();
  else W.addEventListener('load', backgroundModel, { once: true });
})();

