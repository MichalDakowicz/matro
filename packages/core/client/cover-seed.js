export function coverSeed(key) {
  let hash = 7;
  for (const char of String(key)) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return { hue: hash % 360, variant: hash % 4 };
}
