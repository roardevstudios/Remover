/* Public site configuration — never put secrets here (this file is served to every visitor).
 * geminiProxyUrl: the server-side proxy that holds the Gemini key (api/gemini.js on Vercel, or worker/).
 * Set to '' to use the bring-your-own-key option in the app instead. */
window.CLEARCUT_CONFIG = window.CLEARCUT_CONFIG || { geminiProxyUrl: 'https://clearcut-remover.vercel.app/api/gemini' };
