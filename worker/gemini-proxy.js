/* Cloudflare Worker: keeps the Gemini API key server-side so the static site never contains it.
 * Secrets/config (set in Cloudflare, NOT in this repo):
 *   GEMINI_API_KEY   (secret)   – `npx wrangler secret put GEMINI_API_KEY`
 *   ALLOWED_ORIGINS  (variable) – e.g. "https://<user>.github.io" (comma-separated)
 * The client may only send 1–3 small JPEG frames; the prompt and model are fixed here, so this is not a
 * general-purpose Gemini relay. */
const PROMPT = 'These are frames from the same video, taken at different times. Find on-screen overlays that stay at the same position in every frame: watermarks, channel or app logos, username handles, corner badges. Ignore the main video content, moving objects, and subtitles or captions. ' +
  'Return only a JSON array (maximum 3 items) of objects {"label": string, "box_2d": [ymin, xmin, ymax, xmax], "confidence": number 0-1} with coordinates normalised to 0-1000 over the frame. Return [] if there is no such overlay.';
const MODEL = 'gemini-2.5-flash';
const MAX_FRAMES = 3, MAX_B64 = 450000;

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const ok = allowed.includes(origin);
    const cors = ok ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {};
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: ok ? 204 : 403, headers: { ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } });
    }
    if (req.method !== 'POST' || !ok) return new Response('Forbidden', { status: 403 });
    if (!env.GEMINI_API_KEY) return new Response('Server not configured', { status: 500, headers: cors });

    let frames;
    try { ({ frames } = await req.json()); } catch { return new Response('Bad JSON', { status: 400, headers: cors }); }
    if (!Array.isArray(frames) || frames.length < 1 || frames.length > MAX_FRAMES ||
        frames.some(f => typeof f !== 'string' || f.length > MAX_B64 || !/^[A-Za-z0-9+/=]+$/.test(f))) {
      return new Response('Invalid frames', { status: 400, headers: cors });
    }
    const upstream = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: PROMPT }, ...frames.map(data => ({ inline_data: { mime_type: 'image/jpeg', data } }))] }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json' },
      }),
    });
    return new Response(upstream.body, { status: upstream.status, headers: { ...cors, 'content-type': 'application/json' } });
  },
};
