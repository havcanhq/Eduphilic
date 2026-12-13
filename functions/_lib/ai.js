// Shared by name.js and doubt.js: same-site + login check, then one Gemini JSON call (secret: GEMINI_KEY).
import { json, fail, verifyIdToken } from "./fb.js";
import { hit } from "./rl.js";

export async function caller(request, key, limit) {
  const origin = request.headers.get("origin");
  if (!origin || new URL(origin).host !== new URL(request.url).host) fail("origin");
  const token = (request.headers.get("authorization") || "").replace(/^Bearer /, "");
  const c = await verifyIdToken(token);
  const uid = String(c.user_id || c.sub || "");
  if (!/^[\w-]{1,128}$/.test(uid)) fail("login", 401);
  if (!hit(key + ":" + uid, limit, 60000)) fail("slow-down", 429);
  return { c, uid, token, body: (await request.json().catch(() => null)) || {} };
}

export async function gemini(env, system, data, properties) {
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", {
    method: "POST", signal: AbortSignal.timeout(9000),
    headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: JSON.stringify(data) }] }],
      generationConfig: { responseMimeType: "application/json", responseSchema: { type: "OBJECT", properties, required: Object.keys(properties) } }
    })
  });
  if (!r.ok) fail("ai", 502);
  return JSON.parse((await r.json()).candidates[0].content.parts[0].text);
}
export const oops = e => json({ error: e.error || "server" }, e.status || 500);
