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
