/** Which edges of a horizontal row still hide content: the left once it has scrolled, the right until the end is reached. */
export const edgesOf = (x: number, content: number, view: number) => ({ start: x > 1, end: view > 0 && content - view - x > 1 });
