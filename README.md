# ClearCut

A static, browser-based video toolkit for GitHub Pages. It includes local file preview and WebM export with a lower-right blur/color patch, plus a crop mode and TikTok URL checker.

## Run locally
Open `index.html` in a modern browser. No build step is required.

## GitHub Pages
In the repository settings, enable Pages from the `main` branch and `/ (root)`. The app is static and can be hosted directly.

## Notes
- Source videos are opened with a local object URL; the app does not upload them.
- Export uses the browser's MediaRecorder and produces WebM.
- The blur and color patch are simple visual overlays. They cannot restore pixels hidden by a watermark.
- TikTok media downloading is not implemented: static browser hosting cannot reliably retrieve TikTok video files, and saving depends on TikTok's options and creator permissions.
