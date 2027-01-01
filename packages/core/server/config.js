const path = require('node:path');

const dataDir = path.resolve(process.env.MATRO_DATA || path.join(__dirname, '../../../apps/server/data'));
const binary = (env, pkg, fallback) => {
  if (process.env[env]) return process.env[env];
  try { const value = require(pkg); return (typeof value === 'string' ? value : value.path) || fallback; } catch { return fallback; }
};

// The Mnemo site the browser is sent to: an http(s) address, or startup stops with a clear message.
const webOrigin = (value = 'https://log-mnemo.web.app') => {
  let parsed;
  value = String(value).trim();
  try { parsed = new URL(value); } catch { parsed = null; }
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash || value.endsWith('?') || value.endsWith('#')) throw new Error('MATRO_MNEMO_WEB must be an http(s) address, such as https://log-mnemo.web.app');
  return value.replace(/\/+$/, '');
};

module.exports = {
  webOrigin,
  port: Number(process.env.PORT || 8484),
  host: process.env.HOST || '0.0.0.0',
  dataDir,
  // The commit an image was built from, baked in by the Dockerfile.
  commit: process.env.DEPLOY_COMMIT || null,
  // Uploads from the head account land here; the folder is registered as a library folder automatically.
  mediaDir: path.resolve(process.env.MATRO_MEDIA || path.join(dataDir, 'media')),
  publicDir: path.join(__dirname, '../../../apps/web/dist'),
  libraryFolders: (process.env.MATRO_LIBRARY || '').split(',').map(p => p.trim()).filter(Boolean).map(p => path.resolve(p)),
  watchLibrary: process.env.MATRO_WATCH_LIBRARY !== '0',
  trustProxy: ['1', 'cloudflare'].includes(process.env.MATRO_TRUST_PROXY),
  cloudflareProxy: process.env.MATRO_TRUST_PROXY === 'cloudflare',
  trustProxyFrom: process.env.MATRO_TRUST_PROXY_FROM,
  mnemoUrl: process.env.MATRO_MNEMO_URL,
  mnemoAnonKey: process.env.MATRO_MNEMO_ANON_KEY,
  mnemoWeb: webOrigin(process.env.MATRO_MNEMO_WEB || undefined),
  publicUrl: process.env.MATRO_PUBLIC_URL,
  openSubtitlesKey: process.env.MATRO_OPENSUBTITLES_KEY?.trim(),
  ollamaUrl: process.env.MATRO_OLLAMA_URL,
  ollamaModel: process.env.MATRO_OLLAMA_MODEL || 'gemma4:e4b',
  ollamaContext: Number(process.env.MATRO_OLLAMA_CONTEXT || 8192),
  maxTranscodes: Number(process.env.MATRO_MAX_TRANSCODES || 4),
  maxUploadBytes: Number(process.env.MATRO_MAX_UPLOAD_GB || 64) * 1024 ** 3,
  ffmpeg: binary('MATRO_FFMPEG', 'ffmpeg-static', 'ffmpeg'),
  ffprobe: binary('MATRO_FFPROBE', 'ffprobe-static', 'ffprobe'),
  sessionDays: 30
};
