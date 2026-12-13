// LiveKit helpers shared by token.js and lkhook.js
import { b64u, encJson } from "./fb.js";
export const ROOM = "eduphilic-test";

export async function sign(env, sub, video, ttl, name) {
  const now = Math.floor(Date.now() / 1000);
  const data = encJson({ alg: "HS256", typ: "JWT" }) + "." +
    encJson({ iss: env.LIVEKIT_API_KEY, sub, name: name || sub, nbf: now - 10, exp: now + ttl, video });
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.LIVEKIT_API_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return data + "." + b64u(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data))));
}

// returns the HTTP status of LiveKit (404 = participant already gone)
export async function removeParticipant(env, identity) {
  const admin = await sign(env, "server", { room: ROOM, roomAdmin: true }, 60);
  const r = await fetch(env.LIVEKIT_URL.replace(/^ws/, "http").replace(/\/$/, "") + "/twirp/livekit.RoomService/RemoveParticipant", {
    method: "POST",
    headers: { authorization: "Bearer " + admin, "content-type": "application/json" },
    body: JSON.stringify({ room: ROOM, identity })
  });
  return r.status;
}
