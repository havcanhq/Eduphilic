// Cloudflare Pages Function: POST /api/lkhook   (LiveKit webhook)
// LiveKit tells the SERVER when a student joins / leaves the room. The server writes the attendance,
// so a student can no longer "write" that he watched. Students have no write access to attSrv at all.
// Setup: LiveKit Cloud > Settings > Webhooks > add  https://<your-site>/api/lkhook
// Needs: LIVEKIT_API_KEY, LIVEKIT_API_SECRET, LIVEKIT_URL, FIREBASE_SA (all as Pages secrets/variables)
import { json, b64uToBytes, adminDb } from "../_lib/fb.js";
import { removeParticipant, ROOM } from "../_lib/lk.js";

const te = new TextEncoder(), td = new TextDecoder();
const norm = s => String(s || "").replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");

// LiveKit signs every webhook: JWT (HS256, our API secret) whose "sha256" claim is the hash of the body
async function verifyHook(env, header, raw) {
  try {
    const p = String(header || "").replace(/^Bearer\s+/i, "").trim().split(".");
    if (p.length !== 3) return false;
    const key = await crypto.subtle.importKey("raw", te.encode(env.LIVEKIT_API_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    if (!(await crypto.subtle.verify("HMAC", key, b64uToBytes(p[2]), te.encode(p[0] + "." + p[1])))) return false;
    const c = JSON.parse(td.decode(b64uToBytes(p[1])));
    if (c.iss !== env.LIVEKIT_API_KEY) return false;
    if (c.exp && c.exp * 1000 < Date.now() - 60000) return false;
    const h = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(raw)))));
    return norm(c.sha256) === norm(h);
  } catch (e) { return false; }
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.LIVEKIT_API_KEY || !env.LIVEKIT_API_SECRET || !env.LIVEKIT_URL || !env.FIREBASE_SA) return json({ error: "setup" }, 500);
    const raw = await request.text();
    if (!(await verifyHook(env, request.headers.get("authorization"), raw))) return json({ error: "auth" }, 401);

    const ev = JSON.parse(raw), p = ev.participant || {};
    const m = /^Student-([1-9]|[1-7][0-9]|80)$/.exec(String(p.identity || ""));
    const sid = String(p.sid || "");
    if (!m || !/^[\w-]{3,64}$/.test(sid) || (ev.room && ev.room.name && ev.room.name !== ROOM)) return json({ ok: true, skip: true });
    const ts = (Number(ev.createdAt) || 0) * 1000 || Date.now();
    const identity = "Student-" + m[1];

    if (ev.event === "participant_joined") {
      const at = await adminDb(env, "live/at");
      if (!at) return json({ ok: true, skip: "not-live" });
      const uid = await adminDb(env, "seats/" + at + "/" + m[1]);
      if (!uid) return json({ ok: true, skip: "no-seat" });

      // second line of defence: a removed / suspended / kicked student must not stay in the room
      const [removed, until, kicked] = await Promise.all([
        adminDb(env, "removed/" + uid), adminDb(env, "suspended/" + uid + "/until"), adminDb(env, "liveKicked/" + at + "/" + uid)]);
      if (removed || kicked || Number(until) > Date.now()) {
        await removeParticipant(env, identity);
        return json({ ok: true, removed: true });
      }

      const st = (await adminDb(env, "students/" + uid)) || {};
      await adminDb(env, "attSrv/" + at + "/" + uid, { method: "PATCH",
        body: { name: String(st.name || "Student").slice(0, 40), cls: st.cls || 0, seat: Number(m[1]) } });
      await adminDb(env, "attSrv/" + at + "/" + uid + "/s/" + sid, { method: "PATCH", body: { a: ts } });
      await adminDb(env, "attSid/" + sid, { method: "PUT", body: { at, uid } });
      return json({ ok: true });
    }

    if (ev.event === "participant_left") {
      let ref = await adminDb(env, "attSid/" + sid);
      if (!ref) { // left event arrived before (or without) the joined event: fall back to the current class
        const at = await adminDb(env, "live/at");
        const uid = at ? await adminDb(env, "seats/" + at + "/" + m[1]) : null;
        if (!at || !uid) return json({ ok: true, skip: true });
        ref = { at, uid };
      }
      const b = { b: ts }, ja = (Number(p.joinedAt) || 0) * 1000;
      if (ja > 0 && ja <= ts) b.a = ja;
      await adminDb(env, "attSrv/" + ref.at + "/" + ref.uid + "/s/" + sid, { method: "PATCH", body: b });
      await adminDb(env, "attSid/" + sid, { method: "DELETE" });
      return json({ ok: true });
    }

    return json({ ok: true, skip: true });
  } catch (e) {
    return json({ error: e.error || "server" }, e.status && e.status >= 500 ? e.status : 500);
  }
}
