// 滑动窗口只记录已接受的请求，同一个键最多保留 limit 个时间戳。
function createLimiter(limit, now) {
  const hits = new Map();
  let nextSweep = 0;
  return (key) => {
    const t = now();
    const cutoff = t - 60000;
    if (t >= nextSweep) {
      for (const [k, times] of hits) if (times[times.length - 1] <= cutoff) hits.delete(k);
      nextSweep = t + 60000;
    }
    const times = (hits.get(key) || []).filter((v) => v > cutoff);
    if (times.length >= limit) return true;
    times.push(t);
    hits.set(key, times);
    return false;
  };
}
module.exports = { createLimiter };
