/* ClearCut Brain — a tiny on-device model that improves with every confirmed job.
 * Stores only small numbers in localStorage (weights, a position heat-map, 24×24 edge patches of
 * logos you removed). No video, frames or images are ever stored or sent anywhere.
 *  - Scorer: logistic regression over candidate features, trained online (SGD) from your final box.
 *  - Heat-map: where marks tend to sit, per portrait / landscape / square video.
 *  - Templates: shapes of marks you removed before, so a repeat logo is recognised and re-proposed.
 */
'use strict';
const Brain = (() => {
  const KEY = 'clearcut.brain.v1';
  const DEF_W = [-1.5, 0.6, 0.8, 0.2, -0.4, 1.0, 1.0, 1.0, 2.0, 0.3];
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const sigmoid = z => 1 / (1 + Math.exp(-z));
  const P = 24; // template patch size

  const fresh = () => ({ v: 1, w: DEF_W.slice(), heat: { p: Array(64).fill(0), l: Array(64).fill(0), s: Array(64).fill(0) },
    templates: [], jobs: 0, tries: 0, hits: 0, hist: [], bySource: {} });
  let m = (() => {
    try { const j = JSON.parse(localStorage.getItem(KEY)); if (j && j.v === 1 && j.w.length === DEF_W.length) return j; } catch { /* fresh */ }
    return fresh();
  })();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(m)); } catch { /* storage full or blocked */ } };
  const cls = ar => (ar < 0.9 ? 'p' : ar > 1.1 ? 'l' : 's');

  function iou(a, b) {
    const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y), x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
    const i = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
    return i / (a.w * a.h + b.w * b.h - i || 1);
  }
  function pxRect(an, r) {
    return { x0: clamp(Math.floor(r.x * an.AW), 0, an.AW - 1), y0: clamp(Math.floor(r.y * an.AH), 0, an.AH - 1),
      x1: clamp(Math.ceil((r.x + r.w) * an.AW) - 1, 0, an.AW - 1), y1: clamp(Math.ceil((r.y + r.h) * an.AH) - 1, 0, an.AH - 1) };
  }
  function prior(ar, cx, cy) {
    const h = m.heat[cls(ar)], mx = Math.max(...h);
    if (mx <= 0) return 0;
    return (h[clamp((cy * 8) | 0, 0, 7) * 8 + clamp((cx * 8) | 0, 0, 7)] / mx) * Math.min(1, m.jobs / 3);
  }
  /** Max-pooled 24×24 patch of the persistence map inside rect (keeps thin strokes). */
  function patch(an, r) {
    const p = pxRect(an, r), w = p.x1 - p.x0 + 1, h = p.y1 - p.y0 + 1, out = new Float32Array(P * P);
    for (let v = 0; v < P; v++) for (let u = 0; u < P; u++) {
      const xa = p.x0 + Math.floor((u * w) / P), xb = p.x0 + Math.max(Math.floor((u * w) / P), Math.ceil(((u + 1) * w) / P) - 1);
      const ya = p.y0 + Math.floor((v * h) / P), yb = p.y0 + Math.max(Math.floor((v * h) / P), Math.ceil(((v + 1) * h) / P) - 1);
      let mx = 0;
      for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) mx = Math.max(mx, an.pers[y * an.AW + x]);
      out[v * P + u] = Math.min(1, mx / (an.thr * 2));
    }
    return out;
  }
  function cosine(a, b) {
    let d = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
    return na && nb ? d / Math.sqrt(na * nb) : 0;
  }
  function tmplScore(an, r) {
    if (!m.templates.length) return 0;
    const ar = (r.w * an.AW) / (r.h * an.AH), pa = patch(an, r);
    let best = 0;
    for (const t of m.templates) {
      const q = ar / t.ar; if (q < 0.67 || q > 1.5) continue;
      best = Math.max(best, (cosine(pa, Float32Array.from(t.patch)) - 0.3) / 0.7);
    }
    return clamp(best, 0, 1);
  }

  /** Feature vector for a normalised rect, from the current video's analysis. */
  function features(an, r) {
    const p = pxRect(an, r);
    let strong = 0, sum = 0;
    for (let y = p.y0; y <= p.y1; y++) for (let x = p.x0; x <= p.x1; x++) { const v = an.pers[y * an.AW + x]; if (v >= an.thr) { strong++; sum += v; } }
    const area = (p.x1 - p.x0 + 1) * (p.y1 - p.y0 + 1), frac = area / an.N;
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2, ed = Math.min(cx, 1 - cx, cy, 1 - cy);
    const ar = (r.w * an.AW) / (r.h * an.AH), avg = strong ? sum / strong : 0;
    const f = [1, ed < 0.2 ? 1 : 0, 1 - Math.min(ed, 0.5) / 0.5, clamp(Math.log10(Math.max(frac, 1e-4) * 1000) / 2, 0, 1),
      clamp(Math.abs(Math.log(ar)) / Math.log(10), 0, 1), clamp(avg / (an.thr * 3), 0, 1), clamp((strong / area) * 2, 0, 1),
      prior(an.AW / an.AH, cx, cy), tmplScore(an, r), clamp(an.motion / 12, 0, 1)];
    return { f, strong, avg };
  }
  const score = f => sigmoid(f.reduce((s, v, i) => s + v * m.w[i], 0));

  /** Remembered marks: propose their old position when there's at least some supporting evidence. */
  function templateCandidates(an) {
    return [...m.templates].sort((a, b) => b.uses - a.uses).slice(0, 2)
      .map(t => ({ rect: { ...t.rect }, strong: features(an, t.rect).strong })).filter(t => t.strong >= 6);
  }

  function sgd(f, y) {
    const p = sigmoid(f.reduce((s, v, i) => s + v * m.w[i], 0)), err = y - p, lr = y ? 0.25 : 0.1;
    for (let i = 0; i < f.length; i++) m.w[i] = clamp(m.w[i] + lr * err * f[i] - 0.002 * (m.w[i] - DEF_W[i]), -4, 5);
  }

  /** Learn from a finished job. `final` is the normalised box the user actually exported with. */
  function learn({ an, cands, final, vw, vh }) {
    if (an) {
      let matched = null;
      for (const c of cands) {
        const hit = iou(c.rect, final) > 0.35; if (hit && !matched) matched = c;
        sgd(features(an, c.rect).f, hit ? 1 : 0);
      }
      if (!matched) sgd(features(an, final).f, 1);
      if (cands.length) {
        const top = [...cands].sort((a, b) => b.score - a.score)[0], ok = iou(top.rect, final) > 0.35;
        m.tries++; if (ok) m.hits++; m.hist.push(ok ? 1 : 0); m.hist = m.hist.slice(-30);
      }
      if (matched) m.bySource[matched.source] = (m.bySource[matched.source] || 0) + 1;
      // template memory
      const pa = Array.from(patch(an, final), v => Math.round(v * 100) / 100), ar = (final.w * an.AW) / (final.h * an.AH);
      const same = m.templates.find(t => cosine(Float32Array.from(t.patch), Float32Array.from(pa)) > 0.85 && iou(t.rect, final) > 0.4);
      if (same) { same.patch = same.patch.map((v, i) => Math.round((v * 0.7 + pa[i] * 0.3) * 100) / 100); same.rect = final; same.uses++; }
      else { m.templates.push({ rect: { ...final }, ar, patch: pa, uses: 1 }); if (m.templates.length > 12) { m.templates.sort((a, b) => b.uses - a.uses); m.templates.length = 12; } }
    }
    // position heat-map
    const c = cls(vw / vh), h = m.heat[c];
    for (let i = 0; i < 64; i++) h[i] *= 0.97;
    const gx = clamp(((final.x + final.w / 2) * 8) | 0, 0, 7), gy = clamp(((final.y + final.h / 2) * 8) | 0, 0, 7);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = gx + dx, y = gy + dy; if (x >= 0 && x < 8 && y >= 0 && y < 8) h[y * 8 + x] += dx || dy ? 0.4 : 1;
    }
    m.jobs++; save();
  }

  const stats = () => ({ jobs: m.jobs, tries: m.tries, hits: m.hits, templates: m.templates.length, recent: m.hist.length ? m.hist.reduce((a, b) => a + b, 0) / m.hist.length : null });
  const reset = () => { m = fresh(); save(); };
  return { features, score, templateCandidates, learn, stats, reset, iou };
})();
