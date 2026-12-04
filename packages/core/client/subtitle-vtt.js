// SRT and WebVTT can be shown as they are with a small fix; anything else (ASS/SSA) needs the server to convert it.
/** @param {string} text @param {string} [filename] @returns {string | null} */
export function toVtt(text, filename = '') {
  const t = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (/^WEBVTT/.test(t)) return t;
  if (/\.srt$/i.test(filename)) return 'WEBVTT\n\n' + t.replace(/(\d\d:\d\d:\d\d),(\d{3})/g, '$1.$2');
  return null;
}
