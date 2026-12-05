/* Optional Gemini assist. OFF by default. When enabled it sends up to 3 small JPEG still frames
 * (max 768 px) to Google's Gemini API using the user's own key, which lives only in this browser
 * (sessionStorage, or localStorage if "remember" is ticked). The key is never part of the site's code. */
'use strict';
const AI = (() => {
  const SK = 'clearcut.gk', LK = 'clearcut.gk.local';
  const MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash'];
  const PROMPT = 'These are frames from the same video, taken at different times. Find on-screen overlays that stay at the same position in every frame: watermarks, channel or app logos, username handles, corner badges. Ignore the main video content, moving objects, and subtitles or captions. ' +
    'Return only a JSON array (maximum 3 items) of objects {"label": string, "box_2d": [ymin, xmin, ymax, xmax], "confidence": number 0-1} with coordinates normalised to 0-1000 over the frame. Return [] if there is no such overlay.';

  const proxyUrl = () => (window.CLEARCUT_CONFIG && window.CLEARCUT_CONFIG.geminiProxyUrl) || '';
  const viaProxy = () => !!proxyUrl();
  const getKey = () => { try { return sessionStorage.getItem(SK) || localStorage.getItem(LK) || ''; } catch { return ''; } };
  const setKey = (k, remember) => { try { sessionStorage.setItem(SK, k); remember ? localStorage.setItem(LK, k) : localStorage.removeItem(LK); } catch { /* storage blocked */ } };
  const clearKey = () => { try { sessionStorage.removeItem(SK); localStorage.removeItem(LK); } catch { /* ignore */ } };
  const remembered = () => { try { return !!localStorage.getItem(LK); } catch { return false; } };

  function fail(kind, message) { return Object.assign(new Error(message), { kind }); }

  /** frames: array of base64 JPEG strings. Resolves to [{label, confidence, rect:{x,y,w,h}}] (normalised 0-1). */
  async function detect({ frames, signal }) {
    const key = getKey();
    if (!viaProxy() && !key) throw fail('nokey', 'No Gemini key is set.');
    const body = JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: PROMPT }, ...frames.map(data => ({ inline_data: { mime_type: 'image/jpeg', data } }))] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json' },
    });
    let res, lastStatus = 0;
    for (const model of viaProxy() ? ['proxy'] : MODELS) {
      try {
        res = viaProxy()
          ? await fetch(proxyUrl(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ frames }), signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
          : await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
            method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
            body, signal, credentials: 'omit', referrerPolicy: 'no-referrer',
          });
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        throw fail('network', 'Couldn\'t reach the Gemini service (offline, blocked, or an extension/firewall is interfering).');
      }
      lastStatus = res.status;
      if (res.status !== 404) break; // try the fallback model only if this one doesn't exist
    }
    if (!res.ok) {
      if (res.status === 400 || res.status === 401 || res.status === 403) throw fail('auth', 'Gemini rejected the key or the request (' + res.status + '). Check the key, that the Generative Language API is enabled, and any referrer restrictions.');
      if (res.status === 429) throw fail('quota', 'Gemini rate limit or quota reached. Try again later.');
      throw fail('server', 'Gemini returned an error (' + lastStatus + ').');
    }
    let text;
    try { const j = await res.json(); text = j.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || ''; } catch { throw fail('parse', 'Gemini sent an unreadable response.'); }
    let arr;
    try { arr = JSON.parse(text.replace(/^```(?:json)?|```$/g, '').trim()); } catch { throw fail('parse', 'Gemini\'s answer wasn\'t valid JSON, so it was ignored.'); }
    if (!Array.isArray(arr)) arr = [];
    const clamp01 = v => Math.min(1, Math.max(0, v));
    return arr.slice(0, 3).map(o => {
      const b = o && o.box_2d; if (!Array.isArray(b) || b.length !== 4 || b.some(v => typeof v !== 'number')) return null;
      const [y0, x0, y1, x1] = b.map(v => clamp01(v / 1000));
      const rect = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
      if (rect.w < 0.01 || rect.h < 0.01 || rect.w * rect.h > 0.25) return null; // implausibly large for a watermark
      return { label: String(o.label || 'overlay').slice(0, 40), confidence: clamp01(+o.confidence || 0.5), rect };
    }).filter(Boolean);
  }
  const available = () => viaProxy() || !!getKey();
  return { getKey, setKey, clearKey, remembered, detect, viaProxy, available };
})();
