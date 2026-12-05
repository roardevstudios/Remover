# ClearCut

A private, static, in-browser video toolkit for **videos you own or have permission to edit**. Mark a small overlay (such as a corner logo) — or let **Auto mode** find it — then **remove it by filling the area in from its surroundings** (or blur, pixelate or cover it), and export. Processing happens on your device. No server, no account, no build step, no dependencies. An optional, off-by-default Gemini check is the only feature that sends anything off the device (3 small frames, only if you enable it).

## What it does

1. **Video** – open a local file (MP4 / MOV / WebM, as far as your browser can decode it) or import from a link (see limits below).
2. **Mark** – scrub to a frame where the mark is visible, then place a region:
   - **Suggest a region (estimate)** analyses ~8–16 downscaled frames locally and proposes up to three small regions containing edges that stay in the same place while the rest of the picture changes. It never crops anything automatically; you review and adjust the yellow box before applying anything.
   - **Manual selection** works by touch or mouse: drag empty space to draw, drag the box to move, pull a corner handle to resize. Quick-corner buttons, ± size buttons and arrow keys (Alt+arrows resize) are available too.
3. **Clean & save** – choose an effect, preview it (hold *Hold to see original* to compare), then export:
   - **Remove** (default) – local inpainting: the box is rebuilt from a distance-weighted blend of the pixels around it, smoothed, with film grain matched to the surroundings. Adjustable fill margin. Runs per frame in the browser; no AI model or server.
   - **Blur**, **Pixelate**, **Solid cover** (matching the surroundings or a chosen colour).

The UI is designed phone-first (large touch targets, sticky preview, bottom action bar, no horizontal scrolling) and scales up to tablet and desktop. Tested at 320, 360, 820 and 1366 px widths in Chromium.

### Auto mode, the local model and Gemini

- **Auto remove** (step 2) runs: local frame analysis → candidate boxes → ranking by the on-device model → (optional) Gemini double-check → picks the best box, selects **Remove**, and opens the preview. It never exports by itself; you review with *Hold to see original* first.
- **Precise mask:** when a candidate comes from the detector, Remove repaints only the detected logo pixels (plus a small margin) instead of the whole rectangle, which keeps more of the real background. Editing the box by hand switches back to full-box fill.
- **Local model that improves with use (`brain.js`)**: a small logistic-regression scorer over features such as edge proximity, size, aspect, edge persistence, learned position prior and similarity to remembered marks. When you export, it trains on the box you actually used (candidates that match are positives, the others negatives; a manual box becomes a positive example), updates a position heat-map (per portrait/landscape/square), and stores a 24×24 edge-pattern "template" of the mark so the same logo is proposed again next time. It stores only numbers in `localStorage` — never video, frames or images — can be switched off (*Learn from jobs I export*) and reset in the *AI assist & learning* panel. It is a small online learner, not a neural network: expect it to get better at *your* repeat watermarks, not to gain general vision ability. Its status line shows how often its top suggestion matched your final box.
- **Gemini double-check (`ai.js`, optional, off by default):** either (a) the site owner deploys the included proxy (`worker/`, see `worker/README.md`) and sets `geminiProxyUrl` in `config.js` — the API key then lives only in the proxy's secrets, never in the repo or the served site; or (b) a visitor enters their own Gemini API key in the *AI assist* panel. Either way, tick *Use Gemini* to turn it on.
  **A static site cannot hide a key:** anything shipped to the browser (including keys injected at deploy time or obfuscated) is readable by visitors, so the only way to keep a shared key private is the server-side proxy. ClearCut then sends **3 JPEG still frames (max 768 px) from the current video** to Google's Gemini API and asks for bounding boxes of persistent overlays. Gemini's boxes are snapped to the locally detected pixels when possible and boost agreeing local candidates; they are never trusted blindly. Don't use this on private or sensitive video; Google's terms and data handling apply to what is sent. The key is stored in `sessionStorage` (cleared when the tab closes) or, if you tick *Remember*, in `localStorage`; it is sent only to `generativelanguage.googleapis.com` in the `x-goog-api-key` header. **Never commit an API key to this repository** — it's a public static site, so anything in the code is public. Consider restricting your key by HTTP referrer in Google AI Studio.
- Gemini calls have not been exercised against the live API in the test environment (the code path is covered by a mocked endpoint); error cases (bad key, quota, offline, malformed answer) show plain-language messages and fall back to local detection.

## Honest limitations

**Detection is a heuristic estimate, not recognition.** It can miss translucent, animated or moving watermarks (e.g. ones that bounce around), and it can flag static scenery or burned-in UI. Videos where the picture barely changes are reported as "can't tell" instead of guessing. Always check the suggestion; manual selection is always available.

**Remove is a reconstruction, not a recovery.** The pixels under a watermark are gone; Remove invents a plausible fill from the surroundings. It works well for small marks over smooth or simple backgrounds, and shows smearing or visible patches over detailed texture, faces or text, and moving objects crossing the box (the fill is computed per frame from that frame only, with no motion tracking). Keep the box snug and use *Hold to see original* to judge the result. Hiding a mark does not remove copyright or licensing obligations.

**Links:**
- Page links (TikTok, YouTube, Instagram, Facebook, X, Vimeo…) are **not downloadable** from a static page. Platforms block cross-origin reads, use expiring signed media URLs, may require sign-in, and creators can disable downloads. ClearCut does not scrape, bypass authentication, or circumvent platform restrictions; it explains this and offers to import a file you saved through the platform's own option. For TikTok `/video/<id>` links only, you may click **Show TikTok's own player**, which embeds TikTok's official iframe (this contacts TikTok; it cannot be edited or exported).
- **Direct video file links** (`https://…/clip.mp4`) are fetched with `fetch()` only if the server sends CORS headers. If it does, the file is held in memory on your device and processed locally (limit ~1.5 GB). If it doesn't, ClearCut tries a *preview only*; frames cannot be read, so detection, cleanup and export are disabled and you're told why.
- Malformed URLs, `http://` links from the https site (mixed content), HTML pages, 401/403/404 responses and network failures each produce a plain-language message.

**Export:**
- Export re-records the processed canvas with `MediaRecorder` while the clip plays **once at normal speed**, so it takes about as long as the video, requires the tab to stay open and visible, and re-encodes (some quality loss). Output is capped at 1920 px on the long side.
- **MP4** is offered only if the browser's `MediaRecorder` reports MP4 support (current Chrome/Edge 126+, Safari). Otherwise only **WebM** is offered and the UI says so. The container is sniffed from the final bytes (`ftyp` vs. EBML) and the file extension comes from that check, so WebM data is never saved as `.mp4`.
- Browser-recorded WebM lacks duration metadata in some players (seeking may be limited).
- Audio is captured through the Web Audio API where available; if that fails, export continues without audio and says so.
- A cancel button stops long operations (suggestion analysis, link download, export); settings and the loaded video are kept so you can retry.
- **ffmpeg.wasm is not included.** It would allow MP4 on browsers without native MP4 recording and faster-than-realtime, higher-quality encoding, but costs a ~25–30 MB download, noticeable memory use and CPU time, and its multithreaded build needs cross-origin-isolation headers that GitHub Pages cannot set. It could be added later while still keeping processing local; today, use a desktop converter if you need MP4 and your browser only offers WebM.

## Privacy

By default video files and frames stay on your device: they are read via object URLs, drawn to local canvases and saved by your browser. There is no analytics and no upload. System fonts only (no font CDN). Network activity happens only when you trigger it: fetching a direct video link you enter, clicking the optional TikTok embed, or enabling the optional Gemini check (3 small frames sent to Google). The learning feature stores small numeric patterns locally and can be disabled or reset.

## Run locally

Open `index.html` in a modern browser, or serve the folder: `python3 -m http.server`. No build step.

## Deploy to GitHub Pages

1. Push this repository to GitHub (files live at the repo root: `index.html`, `styles.css`, `app.js`).
2. **Settings → Pages → Build and deployment → Deploy from a branch**, choose `main` and `/ (root)`, save.
3. After the workflow finishes, the site is at `https://<user>.github.io/<repo>/`. All paths are relative, so project sites under a sub-path work.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Markup for the three-step flow |
| `styles.css` | Mobile-first styles |
| `app.js` | Loading, region selection, detection pipeline, effects (incl. inpainting), link handling, export |
| `brain.js` | On-device learner (scorer, heat-map, remembered marks) |
| `ai.js` | Optional Gemini client (own key or proxy) |
| `config.js` | Public site config (proxy URL; no secrets) |
| `worker/` | Cloudflare Worker that holds the Gemini key server-side |
| `DESIGN.md` | Design reference the styles follow |

## Browser support notes

Needs `MediaRecorder`, `canvas.captureStream`, Pointer Events and `ResizeObserver` (all current evergreen browsers). Without MediaRecorder you can still preview and mark a region, but export is disabled with an explanation. iOS Safari may only decode formats it supports (e.g. HEVC `.mov` plays in Safari but not Chrome/Firefox on desktop).
