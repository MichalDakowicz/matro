// Pure sizing and pulse constants for the library loading skeleton; free of React Native so node:test covers it.

export const SKELETON_PULSE = { low: .45, high: .9, rest: .72, halfMs: 900 } as const;

const TITLE_WIDTHS = [.78, .64, .86, .72, .82, .68] as const;
const META_WIDTHS = [.46, .38, .52, .42, .48, .36] as const;

/** Full rows of poster placeholders to fill the visible viewport (at least 3 rows, at most 6). */
export function skeletonCount(columns: number, rowHeight: number, viewportHeight: number) {
  const safeColumns = Math.max(1, Math.floor(Number.isFinite(columns) ? columns : 1));
  const rows = Number.isFinite(rowHeight) && rowHeight > 0 && Number.isFinite(viewportHeight) && viewportHeight > 0
    ? Math.min(6, Math.max(3, Math.ceil(viewportHeight / rowHeight)))
    : 3;
  return rows * safeColumns;
}

export const skeletonTitleWidth = (index: number) => TITLE_WIDTHS[Math.abs(Math.floor(index)) % TITLE_WIDTHS.length];
export const skeletonMetaWidth = (index: number) => META_WIDTHS[Math.abs(Math.floor(index)) % META_WIDTHS.length];
