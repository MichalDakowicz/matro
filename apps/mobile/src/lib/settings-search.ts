/** Settings search, the same rules as the web settings page: case and accents fold away, a section name keeps its whole section. */
export const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Where `query` (already folded) sits in `text`, as [start, end) UTF-16 offsets in the original letters, or null. Each code point
 *  keeps its own span, so surrogate pairs stay whole and the end runs past any combining marks that follow the last matched letter. */
export function locate(text: string, query: string): [number, number] | null {
  let folded = '';
  const from: number[] = [], to: number[] = [];
  let offset = 0;
  for (const char of text) {
    for (const piece of fold(char)) { folded += piece; from.push(offset); to.push(offset + char.length); }
    offset += char.length;
  }
  const start = query ? folded.indexOf(query) : -1;
  if (start < 0) return null;
  let end = to[start + [...query].length - 1];
  for (const char of text.slice(end)) { if (!/^\p{M}$/u.test(char)) break; end += char.length; }
  return [from[start], end];
}
export type SettingRow = { id: string; label: string; hint?: string; terms?: string[] };
export type SettingSection<R extends SettingRow = SettingRow> = { id: string; label: string; rows: R[] };

/** The sections with only the rows that match; a section whose name matches keeps all its rows; no query keeps everything. */
export function filterSettings<R extends SettingRow>(sections: SettingSection<R>[], raw: string): SettingSection<R>[] {
  const query = fold(raw.trim());
  if (!query) return sections;
  return sections.flatMap(section => {
    const rows = locate(section.label, query) ? section.rows : section.rows.filter(row => [row.label, row.hint ?? '', ...(row.terms ?? [])].some(text => locate(text, query)));
    return rows.length ? [{ ...section, rows }] : [];
  });
}

/** Splits `text` around the match so it can be underlined. */
export function highlight(text: string, raw: string): [string, string, string] | null {
  const query = fold(raw.trim()), span = query ? locate(text, query) : null;
  return span ? [text.slice(0, span[0]), text.slice(...span), text.slice(span[1])] : null;
}
