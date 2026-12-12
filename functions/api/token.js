// Cloudflare Pages Function: POST /api/token  (Authorization: Bearer <Firebase ID token>)
// { action:"teacher" } | { action:"student", seat } | { action:"kick", identity }
// Needs: LIVEKIT_API_KEY, LIVEKIT_API_SECRET (secrets), LIVEKIT_URL
const DB = "https://eduphilic-e94b3-default-rtdb.asia-southeast1.firebasedatabase.app/";
const ADMINS = ["eduphilic11@gmail.com", "hello.havcan@gmail.com"];
const ROOM = "eduphilic-test";
const PROJECT = "eduphilic-e94b3";

const json = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const fail = (error, status = 403) => { throw { error, status }; };

const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const enc = o => b64(new TextEncoder().encode(JSON.stringify(o)));

async function sign(env, sub, video, ttl) {
  const now = Math.floor(Date.now() / 1000);
  const data = enc({ alg: "HS256", typ: "JWT" }) + "." +
    enc({ iss: env.LIVEKIT_API_KEY, sub, name: sub, nbf: now - 10, exp: now + ttl, video });
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.LIVEKIT_API_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return data + "." + b64(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data))));
}

// Reads/writes use the caller's own token, so Firebase verifies it and applies the rules.
// soft = a "permission denied" simply means "nothing there" (used for nodes older rule sets do not have)
async function db(path, token, { method = "GET", body, shallow, soft } = {}) {
  const r = await fetch(DB + path + ".json?auth=" + encodeURIComponent(token) + (shallow ? "&shallow=true" : ""),
    { method, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) { if (soft && (r.status === 401 || r.status === 403)) return null; fail("denied"); }
  return r.json();
}

function claims(token) {
  try {
    const p = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const c = JSON.parse(atob(p + "=".repeat((4 - p.length % 4) % 4)));
    // quick sanity checks only; the real signature check is Firebase itself accepting the token in db()
    if (c.aud !== PROJECT || c.iss !== "https://securetoken.google.com/" + PROJECT || !(c.exp * 1000 > Date.now())) throw 0;
    return c;
  } catch (e) { return fail("login", 401); }
}

export async function onRequestPost({ request, env }) {
  try {
    const origin = request.headers.get("origin");
    if (origin && new URL(origin).host !== new URL(request.url).host) fail("origin");
    if (!env.LIVEKIT_API_KEY || !env.LIVEKIT_API_SECRET || !env.LIVEKIT_URL) fail("setup", 500);

    const token = (request.headers.get("authorization") || "").replace(/^Bearer /, "");
    const c = claims(token);
    const uid = String(c.user_id || c.sub || "");
    if (!/^[\w-]{1,128}$/.test(uid)) fail("login", 401);
    let body; try { body = await request.json(); } catch (e) { fail("bad-request", 400); }
    if (!body || typeof body !== "object") fail("bad-request", 400);
    const url = env.LIVEKIT_URL;

    if (body.action === "teacher" || body.action === "kick") {
      if (!ADMINS.includes(String(c.email || "").toLowerCase()) || c.email_verified !== true) fail("admin");
      await db("students", token, { shallow: true }); // admin-only read: proves the token is genuine

      if (body.action === "teacher") {
        return json({ url, token: await sign(env, "teacher",
          { room: ROOM, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true }, 14400) });
      }

      const m = /^Student-([1-9]|[1-7][0-9]|80)$/.exec(body.identity || "");
      if (!m) fail("identity", 400);
      const at = await db("live/at", token);
      if (!at) fail("not-live", 409);
      const target = await db("seats/" + at + "/" + m[1], token);
      if (target) await db("liveKicked/" + at + "/" + target, token, { method: "PUT", body: true });

      const admin = await sign(env, "server", { room: ROOM, roomAdmin: true }, 60);
      const r = await fetch(url.replace(/^ws/, "http").replace(/\/$/, "") + "/twirp/livekit.RoomService/RemoveParticipant", {
        method: "POST",
        headers: { authorization: "Bearer " + admin, "content-type": "application/json" },
        body: JSON.stringify({ room: ROOM, identity: body.identity })
      });
      if (!r.ok && r.status !== 404) fail("livekit", 502); // 404 = already left
      return json({ ok: true });
    }

    if (body.action === "student") {
      const seat = Number(body.seat);
      if (!Number.isInteger(seat) || seat < 1 || seat > 80) fail("seat", 400);
      const [ok, removed, susp, live] = await Promise.all([
        db("students/" + uid + "/ok", token), db("removed/" + uid, token),
        db("suspended/" + uid, token, { soft: true }), db("live", token)]);
      if (!ok) fail("denied");
      if (removed) fail("removed");
      if (susp && Number(susp.until) > Date.now()) fail("removed");
      if (!live || !live.at || (live.hb && Date.now() - live.hb > 150000)) fail("not-live", 409);
      if (await db("liveKicked/" + live.at + "/" + uid, token, { soft: true })) fail("kicked");
      // livePass is readable only if: approved, not removed/suspended/kicked, and (class locked -> already "in")
      const pass = await db("livePass", token, { soft: true });
      if (!pass) fail("locked");
      if (pass.at !== live.at) fail("not-live", 409);
      if ((await db("seats/" + live.at + "/" + seat, token)) !== uid) fail("seat");

      // short life: it is only needed to connect
      return json({ url, token: await sign(env, "Student-" + seat,
        { room: ROOM, roomJoin: true, canPublish: false, canSubscribe: true, canPublishData: true }, 120) });
    }

    return fail("action", 400);
  } catch (e) {
    return json({ error: e.error || "server" }, e.status || 500);
  }
}
