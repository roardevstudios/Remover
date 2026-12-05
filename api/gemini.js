/* Vercel serverless function: keeps the Gemini API key server-side (env var GEMINI_API_KEY).
 * ALLOWED_ORIGINS (env var) = comma-separated site origins, e.g. https://<user>.github.io
 * The client sends only { frames: [1–3 base64 JPEGs] }; prompt and model are fixed here. */
const PROMPT = 'These are frames from the same video, taken at different times. Find on-screen overlays that stay at the same position in every frame: watermarks, channel or app logos, username handles, corner badges. Ignore the main video content, moving objects, and subtitles or captions. ' +
  'Return only a JSON array (maximum 3 items) of objects {"label": string, "box_2d": [ymin, xmin, ymax, xmax], "confidence": number 0-1} with coordinates normalised to 0-1000 over the frame. Return [] if there is no such overlay.';
const MODEL = 'gemini-2.5-flash';
const MAX_FRAMES = 3, MAX_B64 = 450000;

module.exports = async (req, res) => {
  const origin = req.headers.origin || '';
  const allowed = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const ok = allowed.includes(origin);
  if (ok) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
  if (req.method === 'OPTIONS') {
    if (!ok) return res.status(403).end();
    res.setHeader('Access-Control-Allow-Methods', 'POST');
    res.setHeader('Access-Control-Allow-Headers', 'content-type');
    res.setHeader('Access-Control-Max-Age', '86400');
    return res.status(204).end();
  }
  if (req.method !== 'POST' || !ok) return res.status(403).send('Forbidden');
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).send('Server not configured');

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  const frames = body && body.frames;
  if (!Array.isArray(frames) || frames.length < 1 || frames.length > MAX_FRAMES ||
      frames.some(f => typeof f !== 'string' || f.length > MAX_B64 || !/^[A-Za-z0-9+/=]+$/.test(f))) {
    return res.status(400).send('Invalid frames');
  }
  try {
    const up = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: PROMPT }, ...frames.map(data => ({ inline_data: { mime_type: 'image/jpeg', data } }))] }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json' },
      }),
    });
    res.status(up.status).setHeader('content-type', 'application/json').send(await up.text());
  } catch {
    res.status(502).send('Upstream error');
  }
};
