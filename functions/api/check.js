// Cloudflare Pages Function: POST /api/check  { text }  ->  { bad: true|false }
// Needs a Secret named GEMINI_KEY (Pages > Settings > Variables and Secrets).
const MODEL = "gemma-4-26b-a4b-it";

const json = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

export async function onRequestPost({ request, env }) {
  try {
    // only accept calls coming from this same site
    const origin = request.headers.get("origin");
    if (origin && new URL(origin).host !== new URL(request.url).host) return json({ bad: false }, 403);
    if (!env.GEMINI_KEY) return json({ bad: false, nokey: true });

    const body = await request.json();
    const t = String((body && body.text) || "").slice(0, 300);
    if (!t.trim()) return json({ bad: false });

    const prompt =
      "You moderate a school class chat for Indian students. " +
      "Reply with exactly one word: YES if the message contains abuse, profanity, " +
      "sexual or insulting language in English, Hindi or Hinglish (including disguised " +
      "spelling like l0de, ch u t, m@dar), otherwise NO. " +
      "Normal study questions and polite messages are NO.\n" +
      'Message: "' + t + '"';

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    const r = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/" + MODEL + ":generateContent?key=" + env.GEMINI_KEY,
      {
        method: "POST",
        signal: ctrl.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 512 }
        })
      }
    );
    clearTimeout(timer);
    if (!r.ok) return json({ bad: false, limited: true });

    const j = await r.json();
    const parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
    const answer = parts.filter(p => !p.thought).map(p => p.text || "").join(" ").toUpperCase();
    const m = answer.match(/\b(YES|NO)\b(?![\s\S]*\b(YES|NO)\b)/);
    return json({ bad: !!m && m[1] === "YES" });
  } catch (e) {
    return json({ bad: false });
  }
}
