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
