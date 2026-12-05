/* ClearCut — in-browser video cleanup. No server, no dependencies. */
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const video = $('#video');
const state = {
  step: 1,
  loaded: false,       // a video is displayed
  canProcess: false,   // pixels readable (local file or CORS-enabled fetch)
  objectUrl: null,
  blob: null,
  name: '',
  region: null,        // {x,y,w,h} normalised 0..1
  busy: null,          // 'load' | 'detect' | 'export' | null
  abort: null,
  exportUrl: null,
};

/* ---------------------------------------------------------------- helpers */
function fmtTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function fmtBytes(n) {
  if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
  return (n / 1024 / 1024).toFixed(n > 1e8 ? 0 : 1) + ' MB';
}
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) el.append(k instanceof Node ? k : document.createTextNode(k));
  return el;
}
const statusEl = $('#status');
statusEl.addEventListener('click', () => (statusEl.hidden = true));
statusEl.title = 'Tap to dismiss';
let statusTimer;
function notify(msg, kind = '') {
  clearTimeout(statusTimer);
  if (!msg) { statusEl.hidden = true; return; }
  statusEl.textContent = msg;
  statusEl.className = 'status ' + kind;
  statusEl.hidden = false;
  statusTimer = setTimeout(() => (statusEl.hidden = true), kind === 'err' ? 15000 : 6000);
}
function setProgress(box, frac, text) {
  box.hidden = false;
  const bar = $('i', box);
  if (frac == null) { box.classList.add('indet'); bar.style.width = ''; }
  else { box.classList.remove('indet'); bar.style.width = Math.round(clamp(frac, 0, 1) * 100) + '%'; }
  $('span', box).textContent = text || '';
}
const hideProgress = box => { box.hidden = true; box.classList.remove('indet'); };
const abortError = () => Object.assign(new Error('Cancelled'), { name: 'AbortError' });

/* -------------------------------------------------------- stage sizing */
const stage = $('#stage'), stageBox = $('#stageBox');
function fitStage() {
  if (!video.videoWidth) return;
  const ar = video.videoWidth / video.videoHeight;
  const maxW = stageBox.parentElement.clientWidth - 30;
  const maxH = Math.max(150, window.innerHeight * (window.innerWidth >= 960 ? 0.7 : 0.34));
  let w = maxW, hgt = w / ar;
  if (hgt > maxH) { hgt = maxH; w = hgt * ar; }
  stage.style.width = Math.floor(w) + 'px';
  stage.style.height = Math.floor(hgt) + 'px';
}
new ResizeObserver(fitStage).observe($('#stageWrap'));
window.addEventListener('resize', fitStage);

/* ----------------------------------------------------------- navigation */
function goStep(n) {
  if (state.busy === 'export' || state.busy === 'detect') return;
  if (n > 1 && !state.canProcess) return;
  if (n > 2 && !state.region) return;
  state.step = n;
  [1, 2, 3].forEach(i => { $('#panel' + i).hidden = i !== n; });
  $$('#steps button').forEach(b => {
    const i = +b.dataset.step;
    b.classList.toggle('on', i === n);
    b.classList.toggle('done', i < n && (i === 1 ? state.canProcess : !!state.region));
    b.setAttribute('aria-current', i === n ? 'step' : 'false');
  });
  stage.classList.toggle('editing', n === 2);
  $('#compare').hidden = n !== 3;
  syncUI();
  if (n === 3) { updateFormatOptions(); schedulePreview(); }
  syncSel();
  if (n !== 3) { fxCanvas.hidden = true; stage.classList.remove('fxon'); }
  notify('');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
function syncUI() {
  const busy = !!state.busy;
  document.body.classList.toggle('hasvideo', state.loaded);
  const s = $$('#steps button');
  s[0].disabled = busy && state.busy !== 'load' ? true : false;
  s[1].disabled = !state.canProcess || busy;
  s[2].disabled = !state.canProcess || !state.region || busy;
  const next = $('#next'), back = $('#back');
  back.hidden = state.step === 1 || busy;
  back.textContent = state.step === 2 ? 'Back' : 'Back';
  next.classList.remove('danger');
  next.classList.add('primary');
  if (state.busy === 'export') { next.textContent = 'Cancel export'; next.disabled = false; next.classList.replace('primary', 'danger'); return; }
  if (state.step === 1) {
    next.textContent = state.canProcess ? 'Next: mark the overlay' : (state.loaded ? 'Preview only — import a file to continue' : 'Add a video to start');
    next.disabled = !state.canProcess || busy;
  } else if (state.step === 2) {
    next.textContent = state.region ? 'Next: choose cleanup' : 'Draw or pick a region first';
    next.disabled = !state.region || busy;
  } else {
    next.textContent = 'Export video';
    next.disabled = busy;
  }
}
$('#steps').addEventListener('click', e => { const b = e.target.closest('button'); if (b && !b.disabled) goStep(+b.dataset.step); });
$('#back').onclick = () => goStep(state.step - 1);
$('#next').onclick = () => {
  if (state.busy === 'export') return state.abort?.abort();
  if (state.step < 3) goStep(state.step + 1); else startExport();
};
$$('[data-cancel]').forEach(b => b.addEventListener('click', () => state.abort?.abort()));

/* ----------------------------------------------------------- source tabs */
function showTab(which) {
  const file = which === 'file';
  $('#tabFile').setAttribute('aria-selected', file);
  $('#tabLink').setAttribute('aria-selected', !file);
  $('#paneFile').hidden = !file;
  $('#paneLink').hidden = file;
}
$('#tabFile').onclick = () => showTab('file');
$('#tabLink').onclick = () => showTab('link');
$('#replace').onclick = () => { showTab('file'); $('#file').click(); };

/* ------------------------------------------------------- loading a video */
const EXT_RE = /\.(mp4|m4v|mov|webm|ogv|ogg|mkv)(\?|#|$)/i;

function resetForNewVideo() {
  state.region = null;
  state.canProcess = false;
  state.loaded = false;
  clearExportResult();
  $('#suggestions').hidden = true; $('#suggestions').replaceChildren();
  $('#embed').hidden = true; $('#embed').removeAttribute('src');
  video.pause(); video.removeAttribute('src'); video.removeAttribute('crossorigin'); video.load();
  if (state.objectUrl) { URL.revokeObjectURL(state.objectUrl); state.objectUrl = null; }
  state.blob = null;
  syncSel();
}

/** Loads src into the video element; resolves with metadata or rejects with a plain-language error. */
function loadIntoVideo(src) {
  return new Promise((resolve, reject) => {
    const done = fn => v => { clearTimeout(to); video.removeEventListener('loadedmetadata', ok); video.removeEventListener('error', bad); fn(v); };
    const ok = done(resolve), bad = () => done(reject)(new Error('decode'));
    const to = setTimeout(() => done(reject)(new Error('timeout')), 20000);
    video.addEventListener('loadedmetadata', ok);
    video.addEventListener('error', bad);
    $('#stageLoading').hidden = false;
    video.src = src;
    video.load();
  }).then(fixDuration).finally(() => { $('#stageLoading').hidden = true; });
}

/** Browser-recorded WebM files report an infinite duration until the end is seen once. */
async function fixDuration() {
  if (Number.isFinite(video.duration)) return;
  await new Promise(res => {
    const to = setTimeout(res, 4000);
    video.addEventListener('durationchange', function f() {
      if (Number.isFinite(video.duration)) { video.removeEventListener('durationchange', f); clearTimeout(to); res(); }
    });
    video.currentTime = 1e7;
  });
  await new Promise(res => { video.addEventListener('seeked', res, { once: true }); video.currentTime = 0; setTimeout(res, 2000); });
  if (!Number.isFinite(video.duration)) throw new Error('decode');
}

function describeLoadError(e, name) {
  if (e && e.message === 'timeout') return 'The video took too long to start loading. It may be very large or corrupted — try a smaller file.';
  const codeNote = /\.(mov|hevc|h265)$/i.test(name || '') ? ' HEVC/H.265 .mov files from some phones only play in Safari — export as H.264 MP4 first.' : '';
  return 'This browser can\'t play that file (unsupported format or codec, or the file is damaged).' + codeNote + ' MP4 (H.264) and WebM work in most browsers.';
}

async function openBlob(blob, name) {
  resetForNewVideo();
  state.busy = 'load'; syncUI();
  $('#stageEmpty').hidden = true; $('#stageWrap').hidden = false;
  const url = URL.createObjectURL(blob);
  state.objectUrl = url; state.blob = blob; state.name = name;
  try {
    await loadIntoVideo(url);
    if (!video.videoWidth) throw new Error('decode'); // audio-only file
    state.loaded = true; state.canProcess = true;
    afterLoad(name, blob.size);
    notify('Video ready. Next, mark the overlay.', 'ok');
  } catch (e) {
    resetForNewVideo();
    $('#stageWrap').hidden = true; $('#stageEmpty').hidden = false;
    notify(describeLoadError(e, name), 'err');
  } finally { state.busy = null; syncUI(); }
}

function afterLoad(name, size) {
  $('#loadedCard').hidden = false;
  $('#loadedName').textContent = name;
  $('#loadedMeta').textContent = `${video.videoWidth}×${video.videoHeight} · ${fmtTime(video.duration)}${size ? ' · ' + fmtBytes(size) : ''}`;
  $('#stageWrap').hidden = false; $('#stageEmpty').hidden = true;
  $('#stageTag').hidden = true;
  fitStage(); updateTime(); setPlayIcon();
  syncUI();
}

function loadFile(f) {
  if (!f) return;
  const looksVideo = f.type.startsWith('video/') || EXT_RE.test(f.name);
  if (!looksVideo) { notify('That doesn\'t look like a video file. Choose an MP4, MOV or WebM.', 'err'); return; }
  openBlob(f, f.name);
}
const fileInput = $('#file'), drop = $('#drop');
drop.onclick = () => fileInput.click();
fileInput.onchange = e => { loadFile(e.target.files[0]); fileInput.value = ''; };
['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('drag'); }));
['dragleave', 'drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('drag'); }));
drop.addEventListener('drop', e => loadFile(e.dataTransfer.files[0]));

/* ------------------------------------------------------------ transport */
function setPlayIcon() { const p = $('#play'); p.textContent = video.paused ? '▶' : '❚❚'; p.setAttribute('aria-label', video.paused ? 'Play' : 'Pause'); }
function updateTime() {
  $('#time').textContent = `${fmtTime(video.currentTime)} / ${fmtTime(video.duration)}`;
  if (video.duration && document.activeElement !== $('#seek')) $('#seek').value = (video.currentTime / video.duration) * 1000;
}
$('#play').onclick = () => { if (video.paused) video.play().catch(() => notify('Playback was blocked or failed.', 'err')); else video.pause(); };
$('#seek').oninput = e => { if (video.duration) { video.currentTime = (e.target.value / 1000) * video.duration; } };
video.addEventListener('timeupdate', updateTime);
video.addEventListener('play', () => { setPlayIcon(); loopPreview(); });
video.addEventListener('pause', () => { setPlayIcon(); schedulePreview(); });
video.addEventListener('seeked', () => { updateTime(); schedulePreview(); });
video.addEventListener('ended', setPlayIcon);
video.addEventListener('error', () => { if (state.loaded && !state.busy) notify('Playback failed. The file may be damaged or unsupported.', 'err'); });

/* ------------------------------------------------- region selection UI */
const sel = $('#sel');
const MIN = 0.03;
function syncSel() {
  const r = state.region;
  sel.hidden = !r || !state.canProcess;
  if (r) {
    sel.style.left = r.x * 100 + '%'; sel.style.top = r.y * 100 + '%';
    sel.style.width = r.w * 100 + '%'; sel.style.height = r.h * 100 + '%';
  }
  if (state.step === 2) syncUI();
  const s = $$('#steps button'); s[2].disabled = !state.canProcess || !r || !!state.busy;
}
function setRegion(r) {
  r = { ...r };
  r.w = clamp(r.w, MIN, 1); r.h = clamp(r.h, MIN, 1);
  r.x = clamp(r.x, 0, 1 - r.w); r.y = clamp(r.y, 0, 1 - r.h);
  state.region = r; syncSel(); schedulePreview();
}

let drag = null;
stage.addEventListener('pointerdown', e => {
  if (state.step !== 2 || !state.canProcess) return;
  const rect = stage.getBoundingClientRect();
  const px = (e.clientX - rect.left) / rect.width, py = (e.clientY - rect.top) / rect.height;
  const handle = e.target.closest('.h');
  const r = state.region;
  if (handle && r) {
    const hh = handle.dataset.h;
    const ax = hh.includes('w') ? r.x + r.w : r.x, ay = hh.includes('n') ? r.y + r.h : r.y; // opposite corner
    drag = { type: 'resize', ax, ay };
  } else if (e.target.closest('.sel') && r) {
    drag = { type: 'move', dx: px - r.x, dy: py - r.y };
  } else {
    drag = { type: 'draw', ax: clamp(px, 0, 1), ay: clamp(py, 0, 1), moved: false };
  }
  stage.setPointerCapture(e.pointerId);
  e.preventDefault();
});
stage.addEventListener('pointermove', e => {
  if (!drag) return;
  const rect = stage.getBoundingClientRect();
  const px = clamp((e.clientX - rect.left) / rect.width, 0, 1), py = clamp((e.clientY - rect.top) / rect.height, 0, 1);
  if (drag.type === 'move') {
    const r = state.region; setRegion({ ...r, x: px - drag.dx, y: py - drag.dy });
  } else {
    if (drag.type === 'draw') { if (Math.abs(px - drag.ax) < 0.01 && Math.abs(py - drag.ay) < 0.01 && !drag.moved) return; drag.moved = true; }
    let x0 = Math.min(px, drag.ax), x1 = Math.max(px, drag.ax), y0 = Math.min(py, drag.ay), y1 = Math.max(py, drag.ay);
    if (x1 - x0 < MIN) { if (px < drag.ax) x0 = Math.max(0, x1 - MIN); else x1 = Math.min(1, x0 + MIN); }
    if (y1 - y0 < MIN) { if (py < drag.ay) y0 = Math.max(0, y1 - MIN); else y1 = Math.min(1, y0 + MIN); }
    setRegion({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    markManual();
  }
});
const endDrag = () => { drag = null; };
stage.addEventListener('pointerup', endDrag);
stage.addEventListener('pointercancel', endDrag);
function markManual() { $$('.chip').forEach(c => c.classList.remove('active')); }

sel.addEventListener('keydown', e => {
  const r = state.region; if (!r) return;
  const step = e.shiftKey ? 0.04 : 0.01;
  const m = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
  if (!m) return;
  e.preventDefault();
  if (e.altKey) setRegion({ ...r, w: r.w + m[0], h: r.h + m[1] }); else setRegion({ ...r, x: r.x + m[0], y: r.y + m[1] });
});

const CORNER = { tl: [0, 0], tr: [1, 0], bl: [0, 1], br: [1, 1] };
$$('[data-corner]').forEach(b => b.onclick = () => {
  const [cx, cy] = CORNER[b.dataset.corner];
  const ar = video.videoWidth / video.videoHeight || 1;
  const w = 0.22, hgt = clamp(w * ar * 0.35, 0.06, 0.3), m = 0.03;
  markManual();
  setRegion({ x: cx ? 1 - w - m : m, y: cy ? 1 - hgt - m * ar : m * ar, w, h: hgt });
});
$('#grow').onclick = () => scaleRegion(1.2);
$('#shrink').onclick = () => scaleRegion(1 / 1.2);
function scaleRegion(f) {
  const r = state.region; if (!r) { notify('Draw or place a box first.'); return; }
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2, w = clamp(r.w * f, MIN, 1), hh = clamp(r.h * f, MIN, 1);
  setRegion({ x: cx - w / 2, y: cy - hh / 2, w, h: hh });
}
$('#clearSel').onclick = () => { state.region = null; markManual(); syncSel(); schedulePreview(); syncUI(); };

/* ---------------------------------------------------------- effects */
const scratch = document.createElement('canvas'), tiny = document.createElement('canvas');
const hasFilter = 'filter' in CanvasRenderingContext2D.prototype;

function fxSettings() {
  return {
    type: $('input[name=fx]:checked').value,
    strength: +$('#strength').value,
    pad: +$('#pad').value / 100,
    auto: $('#autoColor').checked,
    color: $('#color').value,
  };
}

function ringColor(ctx, x, y, w, h, W, H) {
  const t = Math.max(3, Math.round(Math.min(W, H) * 0.008));
  const rects = [[x, y - t, w, t], [x, y + h, w, t], [x - t, y, t, h], [x + w, y, t, h]];
  let r = 0, g = 0, b = 0, n = 0;
  for (const [rx, ry, rw, rh] of rects) {
    const x0 = clamp(Math.round(rx), 0, W - 1), y0 = clamp(Math.round(ry), 0, H - 1);
    const w0 = clamp(Math.round(rw), 0, W - x0), h0 = clamp(Math.round(rh), 0, H - y0);
    if (w0 < 1 || h0 < 1) continue;
    const d = ctx.getImageData(x0, y0, w0, h0).data;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
  }
  return n ? `rgb(${Math.round(r / n)},${Math.round(g / n)},${Math.round(b / n)})` : '#000';
}

/**
 * Local inpainting: rebuild the box from the pixels around it.
 * 1) distance-weighted blend of the four surrounding edge pixels, 2) a few smoothing passes,
 * 3) grain matched to the surrounding noise so the patch doesn't look flat.
 * This synthesises plausible content; it cannot recover what was under the mark.
 */
function inpaint(ctx, x, y, w, h, W, H, pad) {
  const px = Math.round(w * pad), py = Math.round(h * pad);
  x = clamp(x - px, 0, W - 2); y = clamp(y - py, 0, H - 2);
  w = clamp(w + 2 * px, 2, W - x); h = clamp(h + 2 * py, 2, H - y);
  const hasL = x > 0, hasR = x + w < W, hasT = y > 0, hasB = y + h < H;
  if (!hasL && !hasR && !hasT && !hasB) return;
  const ex = x - (hasL ? 1 : 0), ey = y - (hasT ? 1 : 0);
  const ew = w + (hasL ? 1 : 0) + (hasR ? 1 : 0), eh = h + (hasT ? 1 : 0) + (hasB ? 1 : 0);
  const src = ctx.getImageData(ex, ey, ew, eh).data, ox = x - ex, oy = y - ey;
  const at = (ix, iy, c) => src[((iy + oy) * ew + (ix + ox)) * 4 + c];
  const out = new Float32Array(w * h * 3), edgeDiff = [0, 0];
  // ring noise estimate (difference between neighbouring ring pixels)
  const sample = (ix, iy) => { let s = 0; for (let c = 0; c < 3; c++) s += at(ix, iy, c); return s / 3; };
  if (hasT) for (let i = 1; i < w; i++) { edgeDiff[0] += Math.abs(sample(i, -1) - sample(i - 1, -1)); edgeDiff[1]++; }
  if (hasB) for (let i = 1; i < w; i++) { edgeDiff[0] += Math.abs(sample(i, h) - sample(i - 1, h)); edgeDiff[1]++; }
  if (hasL) for (let j = 1; j < h; j++) { edgeDiff[0] += Math.abs(sample(-1, j) - sample(-1, j - 1)); edgeDiff[1]++; }
  if (hasR) for (let j = 1; j < h; j++) { edgeDiff[0] += Math.abs(sample(w, j) - sample(w, j - 1)); edgeDiff[1]++; }
  const grain = Math.min(14, (edgeDiff[0] / Math.max(1, edgeDiff[1])) * 0.9);
  // 1) weighted edge blend
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const wts = [], pos = [];
    if (hasL) { wts.push(1 / Math.pow(i + 1, 2.5)); pos.push([-1, j]); }
    if (hasR) { wts.push(1 / Math.pow(w - i, 2.5)); pos.push([w, j]); }
    if (hasT) { wts.push(1 / Math.pow(j + 1, 2.5)); pos.push([i, -1]); }
    if (hasB) { wts.push(1 / Math.pow(h - j, 2.5)); pos.push([i, h]); }
    let sw = 0; for (const t of wts) sw += t;
    const o = (j * w + i) * 3;
    for (let c = 0; c < 3; c++) { let v = 0; for (let k = 0; k < wts.length; k++) v += wts[k] * at(pos[k][0], pos[k][1], c); out[o + c] = v / sw; }
  }
  // 2) smoothing passes (Gauss-Seidel); boundary pixels stay fixed to the ring
  const passes = w * h > 90000 ? 4 : 10;
  for (let it = 0; it < passes; it++) for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const o = (j * w + i) * 3;
    for (let c = 0; c < 3; c++) {
      const L = i > 0 ? out[o - 3 + c] : hasL ? at(-1, j, c) : out[o + c];
      const R = i < w - 1 ? out[o + 3 + c] : hasR ? at(w, j, c) : out[o + c];
      const T = j > 0 ? out[o - w * 3 + c] : hasT ? at(i, -1, c) : out[o + c];
      const B = j < h - 1 ? out[o + w * 3 + c] : hasB ? at(i, h, c) : out[o + c];
      out[o + c] = (L + R + T + B) / 4;
    }
  }
  // 3) grain + write back
  const img = ctx.createImageData(w, h), seed = (Math.random() * 1e9) | 0;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    let n = (Math.imul(i * 73856093 ^ j * 19349663 ^ seed, 2654435761) >>> 0) / 4294967296 - 0.5;
    n *= 2 * grain;
    const o = (j * w + i) * 3, d = (j * w + i) * 4;
    img.data[d] = out[o] + n; img.data[d + 1] = out[o + 1] + n; img.data[d + 2] = out[o + 2] + n; img.data[d + 3] = 255;
  }
  ctx.putImageData(img, x, y);
}

/** Draws src into ctx at W×H, then applies the effect to region (normalised). */
function renderFrame(ctx, src, W, H, region, fx) {
  ctx.drawImage(src, 0, 0, W, H);
  if (!region) return;
  const x = Math.round(region.x * W), y = Math.round(region.y * H);
  const w = Math.max(2, Math.round(region.w * W)), hh = Math.max(2, Math.round(region.h * H));
  if (fx.type === 'remove') { inpaint(ctx, x, y, w, hh, W, H, fx.pad); return; }
  if (fx.type === 'cover') {
    ctx.fillStyle = fx.auto ? ringColor(ctx, x, y, w, hh, W, H) : fx.color;
    ctx.fillRect(x, y, w, hh);
    return;
  }
  const s = fx.strength / 100;
  const sctx = scratch.getContext('2d');
  if (fx.type === 'pixelate') {
    const block = Math.max(3, Math.round(s * 0.06 * Math.min(W, H)));
    tiny.width = Math.max(1, Math.ceil(w / block)); tiny.height = Math.max(1, Math.ceil(hh / block));
    const t = tiny.getContext('2d'); t.imageSmoothingEnabled = true;
    t.drawImage(ctx.canvas, x, y, w, hh, 0, 0, tiny.width, tiny.height);
    ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, hh); ctx.clip(); ctx.imageSmoothingEnabled = false;
    ctx.drawImage(tiny, 0, 0, tiny.width, tiny.height, x, y, tiny.width * block, tiny.height * block);
    ctx.restore();
    return;
  }
  // blur
  const radius = Math.max(2, s * 0.035 * Math.max(W, H));
  const pad = Math.ceil(radius * 2);
  const px = clamp(x - pad, 0, W), py = clamp(y - pad, 0, H);
  const pw = clamp(x + w + pad, 0, W) - px, ph = clamp(y + hh + pad, 0, H) - py;
  scratch.width = pw; scratch.height = ph;
  sctx.drawImage(ctx.canvas, px, py, pw, ph, 0, 0, pw, ph);
  ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, hh); ctx.clip();
  if (hasFilter) {
    ctx.filter = `blur(${radius}px)`;
    ctx.drawImage(scratch, px, py);
    ctx.filter = 'none';
  } else { // Safari fallback: repeated down/up-scaling
    const f = Math.max(2, Math.round(radius / 2));
    tiny.width = Math.max(2, Math.ceil(pw / f)); tiny.height = Math.max(2, Math.ceil(ph / f));
    const t = tiny.getContext('2d'); t.imageSmoothingEnabled = true; t.imageSmoothingQuality = 'high';
    t.drawImage(scratch, 0, 0, tiny.width, tiny.height);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(tiny, 0, 0, tiny.width, tiny.height, px, py, pw, ph);
  }
  ctx.restore();
}

/* live preview */
const fxCanvas = $('#fx');
let previewQueued = false;
function previewActive() { return state.step === 3 && $('#livePreview').checked && state.region && state.canProcess && video.readyState >= 2; }
function drawPreview() {
  previewQueued = false;
  if (!previewActive()) { fxCanvas.hidden = true; stage.classList.remove('fxon'); return; }
  const scale = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
  const W = Math.round(video.videoWidth * scale), H = Math.round(video.videoHeight * scale);
  if (fxCanvas.width !== W || fxCanvas.height !== H) { fxCanvas.width = W; fxCanvas.height = H; }
  try {
    renderFrame(fxCanvas.getContext('2d', { willReadFrequently: true }), video, W, H, state.region, fxSettings());
    fxCanvas.hidden = false; stage.classList.add('fxon');
  } catch { fxCanvas.hidden = true; }
}
function schedulePreview() { if (!previewQueued) { previewQueued = true; requestAnimationFrame(drawPreview); } }
function loopPreview() {
  if (video.paused || video.ended || !previewActive()) return;
  drawPreview(); requestAnimationFrame(loopPreview);
}
$$('input[name=fx]').forEach(r => r.addEventListener('change', () => {
  const t = r.value;
  const v = $('input[name=fx]:checked').value;
  $('#removeRow').hidden = v !== 'remove';
  $('#strengthRow').hidden = v === 'remove' || v === 'cover';
  $('#coverRow').hidden = v !== 'cover';
  schedulePreview();
}));
$('#pad').oninput = e => { $('#padVal').textContent = e.target.value + '%'; schedulePreview(); };
$('#strength').oninput = e => { $('#strengthVal').textContent = e.target.value; schedulePreview(); };
['#autoColor', '#color', '#livePreview'].forEach(s => $(s).addEventListener('input', schedulePreview));
$('#autoColor').addEventListener('change', () => { $('#color').disabled = $('#autoColor').checked; });
$('#color').disabled = true;

/* ------------------------------------------------ overlay suggestion */
function seekTo(t, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const to = setTimeout(() => { cleanup(); reject(new Error('Seeking timed out')); }, 10000);
    const ok = () => { cleanup(); resolve(); };
    const ab = () => { cleanup(); reject(abortError()); };
    function cleanup() { clearTimeout(to); video.removeEventListener('seeked', ok); signal?.removeEventListener('abort', ab); }
    video.addEventListener('seeked', ok); signal?.addEventListener('abort', ab);
    video.currentTime = clamp(t, 0, Math.max(0, video.duration - 0.05));
  });
}

/**
 * Heuristic: sample frames, compute per-pixel gradient magnitude, and keep the *low quantile over time*.
 * Edges that are present in (almost) every frame at the same place while the rest of the picture moves
 * are candidates for a persistent overlay. This is an estimate, not recognition.
 */
async function detectOverlays({ signal, onProgress }) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const AW = 240, AH = Math.max(16, Math.round(AW * vh / vw));
  const c = document.createElement('canvas'); c.width = AW; c.height = AH;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const K = clamp(Math.round(video.duration * 1.5), 8, 16), N = AW * AH;
  const grads = [], lumas = [];
  for (let i = 0; i < K; i++) {
    await seekTo(video.duration * (0.04 + 0.92 * (i / (K - 1))), signal);
    ctx.drawImage(video, 0, 0, AW, AH);
    const d = ctx.getImageData(0, 0, AW, AH).data;
    const L = new Float32Array(N), G = new Float32Array(N);
    for (let p = 0; p < N; p++) L[p] = 0.299 * d[p * 4] + 0.587 * d[p * 4 + 1] + 0.114 * d[p * 4 + 2];
    for (let y = 0; y < AH - 1; y++) for (let x = 0; x < AW - 1; x++) {
      const p = y * AW + x; G[p] = Math.abs(L[p + 1] - L[p]) + Math.abs(L[p + AW] - L[p]);
    }
    grads.push(G); lumas.push(L);
    onProgress?.((i + 1) / K);
    await new Promise(r => setTimeout(r)); // keep UI responsive
  }
  // how much does the picture change between samples?
  let motion = 0;
  for (let i = 1; i < K; i++) { let s = 0; for (let p = 0; p < N; p += 7) s += Math.abs(lumas[i][p] - lumas[i - 1][p]); motion += s / (N / 7); }
  motion /= K - 1;
  if (motion < 3) return { items: [], reason: 'static', motion };

  // persistence: 20th percentile of gradient over time
  const q = Math.floor(K * 0.2), pers = new Float32Array(N), tmp = new Float32Array(K);
  for (let p = 0; p < N; p++) { for (let i = 0; i < K; i++) tmp[i] = grads[i][p]; pers[p] = tmp.sort()[q]; }
  const sorted = Float32Array.from(pers).sort();
  const thr = Math.max(14, sorted[Math.floor(N * 0.97)]);
  let mask = new Uint8Array(N);
  for (let p = 0; p < N; p++) mask[p] = pers[p] >= thr ? 1 : 0;
  // dilate to merge letter strokes into one blob
  const R = 3, dil = new Uint8Array(N);
  for (let y = 0; y < AH; y++) for (let x = 0; x < AW; x++) if (mask[y * AW + x]) {
    for (let yy = Math.max(0, y - R); yy <= Math.min(AH - 1, y + R); yy++) for (let xx = Math.max(0, x - R); xx <= Math.min(AW - 1, x + R); xx++) dil[yy * AW + xx] = 1;
  }
  // connected components
  const seen = new Uint8Array(N), found = [], queue = new Int32Array(N);
  for (let s0 = 0; s0 < N; s0++) {
    if (!dil[s0] || seen[s0]) continue;
    let qh = 0, qt = 0; queue[qt++] = s0; seen[s0] = 1;
    let x0 = AW, y0 = AH, x1 = 0, y1 = 0, area = 0, score = 0, strong = 0;
    while (qh < qt) {
      const p = queue[qh++], x = p % AW, y = (p / AW) | 0;
      area++; if (mask[p]) { score += pers[p]; strong++; }
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const n of [p - 1, p + 1, p - AW, p + AW]) {
        if (n < 0 || n >= N || seen[n] || !dil[n]) continue;
        if ((n === p - 1 && x === 0) || (n === p + 1 && x === AW - 1)) continue;
        seen[n] = 1; queue[qt++] = n;
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1, frac = (bw * bh) / N, ar = bw / bh;
    if (frac < 0.0015 || frac > 0.10 || ar > 10 || ar < 0.1 || strong < 12) continue;
    // proximity to a frame edge makes a watermark more plausible
    const cx = (x0 + x1) / 2 / AW, cy = (y0 + y1) / 2 / AH;
    const edgeDist = Math.min(cx, 1 - cx, cy, 1 - cy);
    const near = edgeDist < 0.2;
    found.push({ x0, y0, x1, y1, score: score * (near ? 1.6 : 1), near, avg: score / strong, cx, cy });
  }
  found.sort((a, b) => b.score - a.score);
  const pad = 0.012;
  const items = found.slice(0, 3).map(f => {
    const x = clamp(f.x0 / AW - pad - R / AW * 0.5, 0, 1), y = clamp(f.y0 / AH - pad * 1.6, 0, 1);
    const w = clamp((f.x1 + 1) / AW + pad - x, MIN, 1 - x), hh = clamp((f.y1 + 1) / AH + pad * 1.6 - y, MIN, 1 - y);
    const vert = f.cy < 0.5 ? 'top' : 'bottom', horiz = f.cx < 0.5 ? 'left' : 'right';
    return { region: { x, y, w, h: hh }, where: `${vert} ${horiz}`, near: f.near, confidence: f.near && f.avg > thr * 1.6 ? 'medium' : 'low' };
  });
  return { items, reason: items.length ? 'ok' : 'none', motion };
}

$('#detect').onclick = async () => {
  if (!state.canProcess || state.busy) return;
  const ac = new AbortController(); state.abort = ac; state.busy = 'detect'; syncUI();
  const box = $('#detectProgress'), resume = video.currentTime, btn = $('#detect');
  btn.disabled = true; video.pause();
  setProgress(box, 0, 'Sampling frames on this device…');
  try {
    const res = await detectOverlays({ signal: ac.signal, onProgress: f => setProgress(box, f, `Analysing frames… ${Math.round(f * 100)}%`) });
    const list = $('#suggestions'); list.replaceChildren();
    if (res.reason === 'static') {
      notify('The picture barely changes between frames, so a fixed overlay can\'t be told apart from the scene. Place the box by hand instead.', 'err');
    } else if (!res.items.length) {
      notify('No small persistent overlay found. It may be faint, animated or moving — place the box by hand instead.', 'err');
    } else {
      res.items.forEach((it, i) => {
        const b = h('button', { type: 'button', class: 'chip', onclick: () => { markManual(); b.classList.add('active'); setRegion(it.region); } },
          h('span', {}, `Suggestion ${i + 1} · ${it.where}`), h('small', {}, `${it.confidence} confidence`));
        list.append(b);
      });
      list.hidden = false;
      $('.chip', list).click();
      notify(`Found ${res.items.length} possible region${res.items.length > 1 ? 's' : ''}. This is an estimate — check the yellow box and adjust it.`, 'ok');
    }
  } catch (e) {
    notify(e.name === 'AbortError' ? 'Suggestion cancelled.' : 'Couldn\'t analyse this video: ' + e.message + '. You can still place the box by hand.', e.name === 'AbortError' ? '' : 'err');
  } finally {
    try { await seekTo(resume); } catch { /* ignore */ }
    hideProgress(box); btn.disabled = false; state.busy = null; state.abort = null; syncUI();
  }
};

/* ------------------------------------------------------------ export */
const MP4_CANDIDATES = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4'];
const WEBM_CANDIDATES = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
const canRecord = typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function';
const pickMime = list => canRecord ? list.find(m => { try { return MediaRecorder.isTypeSupported(m); } catch { return false; } }) : undefined;

function updateFormatOptions() {
  const sel = $('#format'), note = $('#formatNote'), mp4 = pickMime(MP4_CANDIDATES), webm = pickMime(WEBM_CANDIDATES);
  const prev = sel.value;
  sel.replaceChildren();
  if (!canRecord) {
    sel.append(h('option', { value: '' }, 'Export unavailable'));
    sel.disabled = true; $('#next').disabled = true;
    note.textContent = 'This browser can\'t record canvas video (MediaRecorder / captureStream missing), so export isn\'t possible here. Try a current Chrome, Edge, Firefox or Safari.';
    return;
  }
  if (mp4) sel.append(h('option', { value: 'mp4' }, 'MP4 (.mp4)'));
  if (webm) sel.append(h('option', { value: 'webm' }, 'WebM (.webm)'));
  if (!mp4 && !webm) { sel.append(h('option', { value: '' }, 'No supported format')); sel.disabled = true; $('#next').disabled = true; note.textContent = 'This browser reports no supported recording format.'; return; }
  sel.disabled = false;
  if ([...sel.options].some(o => o.value === prev)) sel.value = prev;
  note.textContent = mp4
    ? 'This browser can record MP4 directly. The file type is verified before saving, so a WebM is never given an .mp4 name.'
    : 'MP4 recording isn\'t supported by this browser, so the video will be saved as WebM (.webm). WebM plays in Chrome, Firefox, Edge and most desktop players; to get MP4 use Chrome 126+/Safari, or convert the file with a desktop tool. (ffmpeg.wasm is not bundled — see the README.)';
}

function sniffContainer(bytes) {
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(4, 8)) === 'ftyp') return 'mp4';
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'webm';
  return null;
}

const audio = { ctx: null, gain: null, dest: null };
async function audioTracks() {
  if (!audio.ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('no WebAudio');
    audio.ctx = new AC();
    const src = audio.ctx.createMediaElementSource(video);
    audio.gain = audio.ctx.createGain(); audio.dest = audio.ctx.createMediaStreamDestination();
    src.connect(audio.gain); audio.gain.connect(audio.ctx.destination); src.connect(audio.dest);
  }
  await audio.ctx.resume();
  audio.gain.gain.value = 0; // silent while exporting
  return audio.dest.stream.getAudioTracks();
}

function clearExportResult() {
  const box = $('#exportResult'); box.hidden = true; box.replaceChildren();
  if (state.exportUrl) { URL.revokeObjectURL(state.exportUrl); state.exportUrl = null; }
}

async function startExport() {
  if (state.busy || !state.canProcess || !state.region) return;
  const fmt = $('#format').value;
  if (!fmt) { notify('No export format is available in this browser.', 'err'); return; }
  clearExportResult();
  const ac = new AbortController(); state.abort = ac; state.busy = 'export'; syncUI();
  const box = $('#exportProgress'); setProgress(box, 0, 'Starting…');
  const fx = fxSettings(), region = { ...state.region };
  const resumeAt = video.currentTime;
  let rec = null, wake = null, tickId = 0, finished = false;
  try {
    video.pause();
    const sc = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
    const W = Math.max(2, Math.round(video.videoWidth * sc / 2) * 2), H = Math.max(2, Math.round(video.videoHeight * sc / 2) * 2);
    const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: fx.type === 'remove' || (fx.type === 'cover' && fx.auto) });
    renderFrame(ctx, video, W, H, region, fx); // prime the stream
    const stream = canvas.captureStream(30);

    let audioNote = '';
    if ($('#withAudio').checked) {
      try { (await audioTracks()).forEach(t => stream.addTrack(t)); }
      catch { audioNote = ' Audio couldn\'t be captured in this browser, so it was left out.'; }
    }
    const mime = pickMime(fmt === 'mp4' ? MP4_CANDIDATES : WEBM_CANDIDATES);
    if (!mime) throw new Error('This browser can\'t record ' + fmt.toUpperCase() + '.');
    rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: clamp(W * H * 30 * 0.1, 1.5e6, 12e6) });
    const chunks = [];
    rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };

    try { wake = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
    await seekTo(0, ac.signal);

    const finish = new Promise((resolve, reject) => {
      video.addEventListener('ended', resolve, { once: true });
      video.addEventListener('error', () => reject(new Error('Playback stopped unexpectedly.')), { once: true });
      rec.onerror = e => reject(e.error || new Error('The recorder failed.'));
      ac.signal.addEventListener('abort', () => reject(abortError()), { once: true });
    });
    finish.catch(() => {});
    rec.start(1000);
    await video.play();

    const dur = video.duration;
    const tick = () => {
      if (finished) return;
      renderFrame(ctx, video, W, H, region, fx);
      setProgress(box, video.currentTime / dur, `Exporting… ${fmtTime(video.currentTime)} / ${fmtTime(dur)} — keep this tab open`);
      tickId = 'requestVideoFrameCallback' in video ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
    };
    tick();
    await finish;
    finished = true;
    renderFrame(ctx, video, W, H, region, fx);
    setProgress(box, 1, 'Finishing file…');
    const stopped = new Promise(r => (rec.onstop = r));
    rec.stop(); await stopped;

    const blob = new Blob(chunks, { type: rec.mimeType || mime });
    if (!blob.size) throw new Error('The export was empty.');
    const kind = sniffContainer(new Uint8Array(await blob.slice(0, 16).arrayBuffer()));
    if (!kind) throw new Error('The browser produced an unrecognised file, so nothing was saved.');
    const base = state.name.replace(/\.[^.]+$/, '').replace(/[^\w\- ]+/g, '').trim() || 'video';
    const fname = `${base}-clearcut.${kind}`;
    state.exportUrl = URL.createObjectURL(new Blob([blob], { type: kind === 'mp4' ? 'video/mp4' : 'video/webm' }));
    const res = $('#exportResult'); res.replaceChildren(
      h('h4', {}, 'Your video is ready'),
      h('p', {}, `${fname} · ${fmtBytes(blob.size)} · ${kind.toUpperCase()}${kind !== fmt ? ' (the browser used ' + kind.toUpperCase() + ' instead of ' + fmt.toUpperCase() + ')' : ''}`),
      kind === 'webm' ? h('p', {}, 'Saved as WebM: this browser can\'t record MP4. Many social apps and phone galleries need MP4, so convert it first if needed.') : '',
      audioNote ? h('p', {}, audioNote.trim()) : '',
      h('div', { class: 'row' },
        h('a', { class: 'btn primary', href: state.exportUrl, download: fname }, 'Save video'),
        h('button', { type: 'button', class: 'btn ghost', onclick: () => { const v = h('video', { src: state.exportUrl, controls: true, playsinline: true, style: 'width:100%;margin-top:12px;border-radius:12px' }); res.append(v); } }, 'Play result')),
      h('p', { class: 'fine' }, 'Exports are saved by your browser; nothing was uploaded. The original file is unchanged.'));
    res.hidden = false;
    res.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    notify('Export finished.', 'ok');
  } catch (e) {
    finished = true;
    try { if (rec && rec.state !== 'inactive') rec.stop(); } catch { /* ignore */ }
    if (e.name === 'AbortError') notify('Export cancelled. Your settings are kept — you can export again.');
    else notify('Export failed: ' + (e.message || 'unknown error') + ' Your settings are kept; try again, or try a shorter clip or another format.', 'err');
  } finally {
    finished = true;
    video.pause();
    try { if (tickId && 'cancelVideoFrameCallback' in video) video.cancelVideoFrameCallback(tickId); } catch { /* ignore */ }
    if (audio.gain) audio.gain.gain.value = 1;
    try { wake?.release(); } catch { /* ignore */ }
    hideProgress(box);
    try { await seekTo(resumeAt); } catch { /* ignore */ }
    state.busy = null; state.abort = null; syncUI(); schedulePreview();
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state.busy === 'export') notify('Keep this tab visible while exporting — browsers pause video rendering in the background.', 'err');
});

/* --------------------------------------------------------- link workflow */
const PLATFORMS = [
  { re: /(^|\.)tiktok\.com$/i, name: 'TikTok' },
  { re: /(^|\.)(youtube\.com|youtu\.be)$/i, name: 'YouTube' },
  { re: /(^|\.)instagram\.com$/i, name: 'Instagram' },
  { re: /(^|\.)(facebook\.com|fb\.watch)$/i, name: 'Facebook' },
  { re: /(^|\.)(twitter\.com|x\.com)$/i, name: 'X' },
  { re: /(^|\.)vimeo\.com$/i, name: 'Vimeo' },
  { re: /(^|\.)(snapchat\.com|reddit\.com|twitch\.tv|dailymotion\.com)$/i, name: 'this site' },
];
const linkResult = $('#linkResult');
function showLinkResult(kind, title, paras, actions = []) {
  linkResult.className = 'result ' + kind;
  linkResult.replaceChildren(h('h4', {}, title), ...paras.map(p => (p instanceof Node ? p : h('p', {}, p))), actions.length ? h('div', { class: 'row' }, ...actions) : '');
  linkResult.hidden = false;
}
const importBtn = () => h('button', { type: 'button', class: 'btn secondary', onclick: () => { showTab('file'); $('#file').click(); } }, 'Import a video I saved');

async function checkLink() {
  if (state.busy) return;
  const raw = $('#url').value.trim();
  linkResult.hidden = true; $('#embed').hidden = true; $('#embed').removeAttribute('src');
  if (!raw) return showLinkResult('err', 'Paste a link first', ['Enter the full address of a video, for example https://example.com/clip.mp4.']);
  let u;
  try { u = new URL(/^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : 'https://' + raw); } catch { u = null; }
  if (!u || !/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) {
    return showLinkResult('err', 'That doesn\'t look like a valid web link', ['Links must start with http:// or https:// and include a full address, e.g. https://example.com/clip.mp4.']);
  }
  if (u.protocol === 'http:' && location.protocol === 'https:') {
    return showLinkResult('err', 'Insecure link blocked', ['Browsers don\'t let an https page load http:// video. Try the https:// version of the link, or import a saved file.'], [importBtn()]);
  }
  const platform = PLATFORMS.find(p => p.re.test(u.hostname));
  if (platform && !EXT_RE.test(u.pathname)) {
    const actions = [importBtn()];
    const id = platform.name === 'TikTok' && (u.pathname.match(/\/video\/(\d{8,25})/) || [])[1];
    const paras = [
      `This is a ${platform.name === 'this site' ? 'web page' : platform.name + ' page'} link, not a video file. A static web page isn\'t allowed to read video from other sites\' pages: they block cross-origin access, use short-lived signed media addresses, may require sign-in, and creators can turn off downloads. ClearCut doesn\'t try to get around any of that.`,
      'If you own the video or have permission, save it using the platform\'s own Save/Download option (when the creator allows it), then import the saved file here to clean and export it.',
    ];
    if (id) {
      actions.unshift(h('button', { type: 'button', class: 'btn ghost', onclick: () => {
        const f = $('#embed'); f.src = `https://www.tiktok.com/embed/v2/${id}`; f.hidden = false; $('#stageEmpty').hidden = true;
        if (!state.loaded) $('#stageWrap').hidden = true; f.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } }, 'Show TikTok\'s own player'));
      paras.push('The optional player is TikTok\'s official embed. Clicking it contacts TikTok\'s servers; ClearCut doesn\'t see or process that video, and it can\'t be edited or exported here.');
    } else if (platform.name === 'TikTok') {
      paras.push('Short links (vm.tiktok.com) can\'t be resolved from a static page, so no embedded preview is offered for them. Use the full /video/… link to get TikTok\'s own player.');
    }
    return showLinkResult('info', `${platform.name === 'this site' ? 'Page' : platform.name} links can\'t be downloaded here`, paras, actions);
  }

  // Direct-file path
  const ac = new AbortController(); state.abort = ac; state.busy = 'load'; syncUI();
  const box = $('#linkProgress'); setProgress(box, null, 'Contacting server…');
  $('#check').disabled = true;
  try {
    let blob;
    try {
      const res = await fetch(u.href, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', signal: ac.signal });
      if (!res.ok) throw Object.assign(new Error('http'), { status: res.status });
      const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (type.includes('html') || type.includes('json') || type === 'text/plain') throw Object.assign(new Error('notvideo'), { type });
      if (type && !type.startsWith('video/') && type !== 'application/octet-stream' && !EXT_RE.test(u.pathname)) throw Object.assign(new Error('notvideo'), { type });
      const total = +res.headers.get('content-length') || 0;
      if (total > 1.5e9) throw Object.assign(new Error('toolarge'));
      const reader = res.body.getReader(), parts = []; let got = 0;
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        parts.push(value); got += value.length;
        if (got > 1.5e9) { reader.cancel(); throw Object.assign(new Error('toolarge')); }
        setProgress(box, total ? got / total : null, `Downloading to this device… ${fmtBytes(got)}${total ? ' / ' + fmtBytes(total) : ''}`);
      }
      const guess = /\.webm/i.test(u.pathname) ? 'video/webm' : /\.(mov)/i.test(u.pathname) ? 'video/quicktime' : 'video/mp4';
      blob = new Blob(parts, { type: type.startsWith('video/') ? type : guess });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      if (e.message === 'notvideo') return showLinkResult('err', 'That link is a web page, not a video file', [`The server returned ${e.type || 'a non-video response'}. Use a link that ends in a video file (such as .mp4 or .webm), or import a file you saved.`], [importBtn()]);
      if (e.message === 'toolarge') return showLinkResult('err', 'File too large for in-browser processing', ['Files above about 1.5 GB are refused to avoid running out of memory. Import a smaller or trimmed copy.'], [importBtn()]);
      if (e.message === 'http') return showLinkResult('err', `The server answered ${e.status}`, [e.status === 401 || e.status === 403 ? 'The video needs sign-in or permission. ClearCut doesn\'t bypass access controls — import a copy you\'re allowed to use.' : e.status === 404 ? 'The video wasn\'t found at that address.' : 'The server refused the request.'], [importBtn()]);
      // network / CORS: try a preview-only playback
      return await previewOnly(u, box, ac);
    }
    const name = decodeURIComponent((u.pathname.split('/').pop() || 'video').slice(0, 80)) || 'video';
    await openBlob(blob, EXT_RE.test(name) ? name : name + '.mp4');
    if (state.canProcess) {
      const actions = [h('button', { type: 'button', class: 'btn primary', onclick: () => goStep(2) }, 'Mark the overlay')];
      if (blob.type === 'video/mp4' || /mp4/.test(blob.type)) {
        if (state.exportUrl) URL.revokeObjectURL(state.exportUrl);
        const keep = URL.createObjectURL(blob);
        actions.push(h('a', { class: 'btn ghost', href: keep, download: name.endsWith('.mp4') ? name : name + '.mp4' }, 'Save original MP4'));
      }
      showLinkResult('ok', 'Link imported', [`The video was downloaded to this device (${fmtBytes(blob.size)}) because its server allows browser access. It's now being processed locally.`], actions);
    } else {
      showLinkResult('err', 'The file downloaded but can\'t be played', [describeLoadError(null, name)], [importBtn()]);
    }
  } catch (e) {
    if (e.name === 'AbortError') showLinkResult('info', 'Cancelled', ['Nothing was loaded.']);
    else showLinkResult('err', 'Couldn\'t load that link', [e.message || 'Unknown error.'], [importBtn()]);
  } finally {
    hideProgress(box); $('#check').disabled = false;
    if (state.busy === 'load') state.busy = null; state.abort = null; syncUI();
  }
}

/** Server blocks cross-origin reads: see whether the browser can at least show it. */
async function previewOnly(u, box, ac) {
  setProgress(box, null, 'Server doesn\'t allow reading the file — trying a preview only…');
  resetForNewVideo();
  $('#stageEmpty').hidden = true; $('#stageWrap').hidden = false;
  try {
    await loadIntoVideo(u.href);
    state.loaded = true; state.canProcess = false; state.name = u.hostname;
    afterLoad(u.hostname + ' (preview only)', 0);
    $('#loadedMeta').textContent = `${video.videoWidth}×${video.videoHeight} · ${fmtTime(video.duration)} · preview only`;
    $('#stageTag').textContent = 'Preview only'; $('#stageTag').hidden = false;
    showLinkResult('info', 'Preview works, but cleanup and export don\'t', [
      'The video plays, but that server doesn\'t give this page permission to read its pixels (no CORS headers), and the browser enforces that. Frames can\'t be analysed, edited or exported from it.',
      'If you\'re allowed to use this video, save the file from its owner or source and import it here.',
    ], [importBtn()]);
  } catch {
    resetForNewVideo(); $('#stageWrap').hidden = true; $('#stageEmpty').hidden = false;
    showLinkResult('err', 'Couldn\'t access that link', [
      'The browser couldn\'t fetch or play it. Common causes: the server blocks other websites (CORS), the link has expired or needs sign-in, the address isn\'t a video file, or you\'re offline.',
      'ClearCut doesn\'t bypass access controls. If you own or may use this video, save the file and import it.',
    ], [importBtn()]);
  }
}
$('#check').onclick = checkLink;
$('#url').addEventListener('keydown', e => { if (e.key === 'Enter') checkLink(); });

/* ------------------------------------------------------------------ init */
const cmp = $('#compare');
['pointerdown'].forEach(t => cmp.addEventListener(t, e => { e.preventDefault(); cmp.setPointerCapture(e.pointerId); fxCanvas.style.visibility = 'hidden'; cmp.classList.add('hold'); }));
['pointerup', 'pointercancel'].forEach(t => cmp.addEventListener(t, () => { fxCanvas.style.visibility = ''; cmp.classList.remove('hold'); }));
goStep(1);
if (!canRecord) notify('This browser can\'t export video (MediaRecorder unavailable). You can still preview and mark a region.', 'err');
