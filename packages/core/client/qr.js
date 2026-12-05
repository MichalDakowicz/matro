// A QR code as one SVG path, so the browser and the desktop source window draw the same thing.
import { toQR } from 'toqr';

/**
 * @param {string} text
 * @returns {{size: number, path: string}} `size` modules square; `path` fills the dark ones, one unit each.
 */
export function qrCode(text) {
  const modules = toQR(text), size = Math.sqrt(modules.length);
  let path = '';
  modules.forEach((dark, index) => { if (dark) path += `M${index % size} ${Math.floor(index / size)}h1v1h-1z`; });
  return { size, path };
}
