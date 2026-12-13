// Small in-memory rate limiter. Best effort: each Cloudflare isolate keeps its own counters,
// so also add the Cloudflare WAF rate-limit rule described in README.txt.
const M = new Map();
export function hit(key, limit, windowMs) {
  const now = Date.now();
  let a = M.get(key);
  if (!a) { a = []; M.set(key, a); }
  while (a.length && now - a[0] > windowMs) a.shift();
  if (a.length >= limit) return false;
  a.push(now);
  if (M.size > 4000) for (const [k, v] of M) if (!v.length || now - v[v.length - 1] > 3600000) M.delete(k);
  return true;
}
