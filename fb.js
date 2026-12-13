// Shared helpers for the Cloudflare Pages Functions (not a route: no onRequest export).
export const PROJECT = "eduphilic-e94b3";
export const DB = "https://eduphilic-e94b3-default-rtdb.asia-southeast1.firebasedatabase.app/";
export const ADMINS = ["eduphilic11@gmail.com", "hello.havcan@gmail.com"];

export const json = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
export const fail = (error, status = 403) => { throw { error, status }; };

const te = new TextEncoder(), td = new TextDecoder();
export const b64u = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const b64uToBytes = s => {
  s = String(s).replace(/-/g, "+").replace(/_/g, "/"); s += "=".repeat((4 - s.length % 4) % 4);
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
};
export const encJson = o => b64u(te.encode(JSON.stringify(o)));

/* ---------- real Firebase ID token verification (signature + claims) ---------- */
let JWKS = null, JWKS_AT = 0;
async function jwks() {
  if (JWKS && Date.now() - JWKS_AT < 3600000) return JWKS;
  const r = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
  if (!r.ok) fail("server", 502);
  JWKS = (await r.json()).keys || []; JWKS_AT = Date.now();
  return JWKS;
}
export async function verifyIdToken(token) {
  let c;
  try {
    const p = String(token || "").split(".");
    if (p.length !== 3) throw 0;
    const head = JSON.parse(td.decode(b64uToBytes(p[0])));
    c = JSON.parse(td.decode(b64uToBytes(p[1])));
    if (head.alg !== "RS256") throw 0;
    let jwk = (await jwks()).find(k => k.kid === head.kid);
    if (!jwk) { JWKS = null; jwk = (await jwks()).find(k => k.kid === head.kid); } // keys rotate
    if (!jwk) throw 0;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64uToBytes(p[2]), te.encode(p[0] + "." + p[1]));
    const now = Date.now() / 1000;
    if (!ok || c.aud !== PROJECT || c.iss !== "https://securetoken.google.com/" + PROJECT ||
        !(c.exp > now) || !(c.iat <= now + 300) || !c.sub || String(c.sub).length > 128) throw 0;
  } catch (e) { if (e && e.error) throw e; return fail("login", 401); }
  return c;
}

/* ---------- Firebase admin access (service account) for server-written data ---------- */
let ADM = { tok: null, exp: 0 };
export async function adminToken(env) {
  if (ADM.tok && ADM.exp > Date.now() + 60000) return ADM.tok;
  if (!env.FIREBASE_SA) fail("setup", 500);
  let sa; try { sa = JSON.parse(env.FIREBASE_SA); } catch (e) { return fail("setup", 500); }
  const now = Math.floor(Date.now() / 1000);
  const data = encJson({ alg: "RS256", typ: "JWT" }) + "." + encJson({
    iss: sa.client_email, sub: sa.client_email, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
    scope: "https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email"
  });
  const der = Uint8Array.from(atob(String(sa.private_key).replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = b64u(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, te.encode(data))));
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "grant_type=" + encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + data + "." + sig
  });
  if (!r.ok) fail("setup", 500);
  const j = await r.json();
  ADM = { tok: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3000) * 1000 };
  return ADM.tok;
}
// Admin read/write: bypasses the database rules, so only the server can write the nodes the rules lock.
export async function adminDb(env, path, { method = "GET", body } = {}) {
  const tok = await adminToken(env);
  const r = await fetch(DB + path + ".json?access_token=" + encodeURIComponent(tok), {
    method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (!r.ok) fail("db", 502);
  return r.json();
}
