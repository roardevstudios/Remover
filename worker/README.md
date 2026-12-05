# Gemini proxy (keeps the API key off the website and out of the repo)

A static site can't hide a secret: anything the browser can use, a visitor can read. This tiny Cloudflare Worker holds the key server-side; the site only knows the worker's URL.

1. `cd worker && npx wrangler login`
2. Edit `ALLOWED_ORIGINS` in `wrangler.toml` to your Pages origin (e.g. `https://you.github.io`).
3. `npx wrangler secret put GEMINI_API_KEY` — paste a **new** key (revoke any key that was ever pasted in a chat or committed).
4. `npx wrangler deploy` → note the `https://….workers.dev` URL.
5. Put that URL in `config.js` as `geminiProxyUrl`, commit, push. The URL is public by design; the key never is.

Hardening / caveats
- The Origin check stops other *websites*, not scripts that fake the header, so someone who finds the URL can spend your quota. In Google AI Studio/Cloud set a low quota or budget alert, and add a Cloudflare rate-limiting rule for the worker.
- The worker accepts only 1–3 small JPEG frames, and the prompt and model are fixed server-side.
- Frames sent through it reach Google; the app still asks the user to opt in first.
