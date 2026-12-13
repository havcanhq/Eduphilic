// Cloudflare Pages Function: POST /api/token  (Authorization: Bearer <Firebase ID token>)
// { action:"teacher" } | { action:"student", seat } | { action:"kick", identity } | { action:"evict", uid }
// Needs: LIVEKIT_API_KEY, LIVEKIT_API_SECRET (secrets), LIVEKIT_URL
// Optional but recommended: FIREBASE_SA (service account JSON secret) -> server-written attendance
import { DB, ADMINS, json, fail, verifyIdToken, adminDb } from "../_lib/fb.js";
import { sign, removeParticipant, ROOM } from "../_lib/lk.js";
import { hit } from "../_lib/rl.js";

// Reads/writes use the caller's own token, so Firebase verifies it and applies the rules.
// soft = a "permission denied" simply means "nothing there" (used for nodes older rule sets do not have)
async function db(path, token, { method = "GET", body, shallow, soft } = {}) {
  const r = await fetch(DB + path + ".json?auth=" + encodeURIComponent(token) + (shallow ? "&shallow=true" : ""),
    { method, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) { if (soft && (r.status === 401 || r.status === 403)) return null; fail("denied"); }
  return r.json();
}

// Attendance is written by the SERVER (admin access). Students can never write this node.
// Join/leave times are added by /api/lkhook (LiveKit webhook); this only records who was given a pass.
async function markPass(env, token, at, uid, seat) {
  if (!env.FIREBASE_SA) return;
  try {
    const st = (await db("students/" + uid, token, { soft: true })) || {};
    await adminDb(env, "attSrv/" + at + "/" + uid, { method: "PATCH",
      body: { name: String(st.name || "Student").slice(0, 40), cls: st.cls || 0, seat, tokAt: Date.now() } });
  } catch (e) { /* never block joining because of this */ }
}

export async function onRequestPost({ request, env }) {
  try {
    const origin = request.headers.get("origin");
    if (origin && new URL(origin).host !== new URL(request.url).host) fail("origin");

    // cheap flood guard before any real work (best effort; also add the Cloudflare WAF rule from README)
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    if (!hit("tok-ip:" + ip, 60, 60000)) fail("slow-down", 429);

    if (!env.LIVEKIT_API_KEY || !env.LIVEKIT_API_SECRET || !env.LIVEKIT_URL) fail("setup", 500);

    const token = (request.headers.get("authorization") || "").replace(/^Bearer /, "");
    const c = await verifyIdToken(token); // real signature check, not only a sanity check
    const uid = String(c.user_id || c.sub || "");
    if (!/^[\w-]{1,128}$/.test(uid)) fail("login", 401);
    if (!hit("tok-uid:" + uid, 15, 60000)) fail("slow-down", 429);

    let body; try { body = await request.json(); } catch (e) { fail("bad-request", 400); }
    if (!body || typeof body !== "object") fail("bad-request", 400);
    const url = env.LIVEKIT_URL;

    if (body.action === "teacher" || body.action === "cohost" || body.action === "kick" || body.action === "evict") {
      if (!ADMINS.includes(String(c.email || "").toLowerCase()) || c.email_verified !== true) fail("admin");
      await db("students", token, { shallow: true }); // admin-only read: proves the token is genuine

      if (body.action === "teacher") {
        return json({ url, token: await sign(env, "teacher",
          { room: ROOM, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true }, 14400) });
      }

      if (body.action === "cohost") {
        // second admin device: can watch and send drawing commands, publishes no media
        const name = String(body.name || "Admin device").replace(/[<>"'&]/g, "").slice(0, 30);
        return json({ url, token: await sign(env, "co-" + crypto.randomUUID().slice(0, 8),
          { room: ROOM, roomJoin: true, canPublish: false, canSubscribe: true, canPublishData: true }, 14400, name) });
      }

      const at = await db("live/at", token);

      if (body.action === "evict") {
        // remove/suspend while class is running: cut the student out of the live room right now
        const target = String(body.uid || "");
        if (!/^[\w-]{1,128}$/.test(target)) fail("uid", 400);
        if (!at) return json({ ok: true, live: false });
        const seat = await db("seatOf/" + at + "/" + target, token, { soft: true });
        await db("liveKicked/" + at + "/" + target, token, { method: "PUT", body: true });
        if (Number.isInteger(seat) && seat >= 1 && seat <= 80) {
          const st = await removeParticipant(env, "Student-" + seat);
          if (st >= 400 && st !== 404) fail("livekit", 502);
        }
        return json({ ok: true, live: true });
      }

      const m = /^Student-([1-9]|[1-7][0-9]|80)$/.exec(body.identity || "");
      if (!m) fail("identity", 400);
      if (!at) fail("not-live", 409);
      const target = await db("seats/" + at + "/" + m[1], token);
      if (target) await db("liveKicked/" + at + "/" + target, token, { method: "PUT", body: true });
      const st = await removeParticipant(env, body.identity);
      if (st >= 400 && st !== 404) fail("livekit", 502); // 404 = already left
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

      await markPass(env, token, live.at, uid, seat);

      // short life: it is only needed to connect
      return json({ url, token: await sign(env, "Student-" + seat,
        { room: ROOM, roomJoin: true, canPublish: false, canSubscribe: true, canPublishData: true }, 120) });
    }

    return fail("action", 400);
  } catch (e) {
    return json({ error: e.error || "server" }, e.status || 500);
  }
}
