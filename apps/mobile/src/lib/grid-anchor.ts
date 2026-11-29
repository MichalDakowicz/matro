/** The title a grid keeps on screen. `held` while a jump or restore owns it: until the user drags, viewability updates
 * (slivers of the row above, the first frame of a remount) cannot replace it, and a late layout re-applies it. */
export type Anchor = { key: string | null; held: boolean; viewOffset?: number; pendingRestore?: boolean };
export type GridLayout = { columns: number; start?: number; height?: number; reset?: string; hidden?: boolean };

export const freeAnchor: Anchor = { key: null, held: false };
/** Ignore viewability while hidden or while a jump or restore owns the anchor. */
export const viewedAnchor = (anchor: Anchor, key: string | null, hidden = false): Anchor =>
  hidden || anchor.held || anchor.pendingRestore ? anchor : { key, held: false };

/** After the grid's layout changes, the anchor to keep and the title to scroll back to (or null to leave the scroll alone).
 * A new filter or sort drops the anchor. A rotation restores and holds it, deferring until visible if necessary.
 * A later header measurement or gutter change re-applies an anchor still held since the last restore or jump. */
export function settleAnchor(anchor: Anchor, before: GridLayout, now: GridLayout): { anchor: Anchor; restore: string | null } {
  if (now.reset !== before.reset) return { anchor: freeAnchor, restore: null };
  const moved = now.start !== before.start || now.height !== before.height;
  const needsRestore = anchor.pendingRestore || now.columns !== before.columns || (anchor.held && moved);
  if (!anchor.key || !needsRestore) return { anchor, restore: null };
  if (now.hidden) return { anchor: { ...anchor, pendingRestore: true }, restore: null };
  const { pendingRestore, ...saved } = anchor;
  return { anchor: { ...saved, held: true }, restore: saved.key };
}
