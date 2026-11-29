/** The title a grid keeps on screen. `held` while a jump or restore owns it: until the user drags, viewability updates
 * (slivers of the row above, the first frame of a remount) cannot replace it, and a late layout re-applies it. */
export type Anchor = { key: string | null; held: boolean; viewOffset?: number };
/** What the anchor depends on: the column count (it changes on rotation), the row layout, and a filter/sort key. */
export type GridLayout = { columns: number; start?: number; height?: number; reset?: string };

export const freeAnchor: Anchor = { key: null, held: false };
/** The first visible title changed; a held anchor ignores it. */
export const viewedAnchor = (anchor: Anchor, key: string | null): Anchor => anchor.held ? anchor : { key, held: false };

/** After the grid's layout changes, the anchor to keep and the title to scroll back to (or null to leave the scroll alone).
 * A new filter or sort drops the anchor; a new column count (rotation) restores and holds it; any other layout change
 * (header measured late, a gutter coming or going) restores only an anchor still held since the last restore or jump. */
export function settleAnchor(anchor: Anchor, before: GridLayout, now: GridLayout): { anchor: Anchor; restore: string | null } {
  if (now.reset !== before.reset) return { anchor: freeAnchor, restore: null };
  if (now.columns !== before.columns) return { anchor: { ...anchor, held: !!anchor.key }, restore: anchor.key };
  const moved = now.start !== before.start || now.height !== before.height;
  return { anchor, restore: anchor.held && moved ? anchor.key : null };
}
