/** Which edges of a horizontal row still hide content: the left once it has scrolled, the right until the end is reached. Overscroll bounce is clamped away. */
export const edgesOf = (x: number, content: number, view: number) => {
  const at = Math.min(Math.max(x, 0), Math.max(0, content - view));
  return { start: at > 1, end: view > 0 && content - view - at > 1 };
};
