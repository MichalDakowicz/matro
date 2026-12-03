// What the players say while a file loads or fails, and how they name chapters. Shared by desktop, web and mobile.

/** Matro's own messages are written for people and pass through. Platform errors ("fetch failed: java.io.IOException…") become one plain line, with the raw text kept as details. */
export function playbackError(message) {
  // Electron wraps whatever the main process threw in its own IPC wording.
  const text = String(message).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
  if (!/exception|java\.|kotlin\.|fetch failed|failed to fetch|network request failed|no supported source/i.test(text) && !/\bE[A-Z]{3,}\b|\w+Error\b/.test(text)) return { text, details: '' };
  const network = /fetch failed|failed to fetch|network|IOException|socket|timed? ?out|resolve host|ECONN|ETIMEDOUT|ENOTFOUND/i.test(text);
  return { text: network ? 'Matro couldn’t reach the server. Check the connection, then try again.' : 'Something went wrong while opening this file.', details: text };
}

/** One line while a file is prepared; the elapsed time shows that it is still working. */
export const preparingLabel = clock => `Preparing playback · ${clock}`;

/** Probing titles an unnamed chapter "Chapter"; number those and empty ones by their place. */
export const chapterName = (title, index) => {
  const name = String(title ?? '').trim();
  return name && name !== 'Chapter' ? name : `Chapter ${index + 1}`;
};

/** The chapter playing at `time`, or -1 before the first one. */
export function chapterIndex(chapters, time) {
  let found = -1;
  (chapters || []).forEach((chapter, index) => { if (chapter.start <= time + .25) found = index; });
  return found;
}
