/** Settings search, the same rules as the web settings page: case and accents fold away, a section name keeps its whole section. */
export const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Where `query` (already folded) sits in `text`, as [start, end) in the original letters, or null. */
export function locate(text: string, query: string): [number, number] | null {
  let folded = '';
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) for (const ch of fold(text[i])) { folded += ch; at.push(i); }
  const start = query ? folded.indexOf(query) : -1;
  return start < 0 ? null : [at[start], at[start + query.length - 1] + 1];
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
