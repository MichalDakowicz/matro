import { titleKey } from '../../../../packages/core/client/library.ts';
import type { Item } from '../../../../packages/core/client/server.ts';

/** The title page to show once the player closes; null when the file is no longer in the library. */
export const titleAfterPlayer = (items: Item[], playing: Item) => items.some(item => item.id === playing.id) ? titleKey(playing) : null;
