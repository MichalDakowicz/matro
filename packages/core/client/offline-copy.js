// Wording for saved titles, shared so the browser and the phone say the same thing about the same state.
import { transferRate } from './download-text.js';
import { formatBytes, runtimeText } from './media-text.js';

export const SAVED_COPY = {
  title: 'Saved for offline',
  empty: 'Choose Save offline on a movie or episode to watch it without a connection.',
  done: 'Saved for offline playback.',
  reconnect: 'Reconnect to save titles for offline playback.',
  capHeading: 'Storage cap',
  capBody: 'Matro stops adding episodes automatically when the cap is reached and never removes anything you saved yourself.',
  batches: 'Batches',
  pauseBatch: 'Pause batch',
  resumeBatch: 'Resume batch',
  cancelBatch: 'Cancel batch',
  cancelBatchTitle: 'Cancel this batch?',
  cancelBatchBody: 'Downloads that have not finished are removed from this device. Titles already saved stay.',
  keepGoing: 'Keep going',
  removeTitle: 'Remove this download?',
  cancel: 'Cancel',
  remove: 'Remove',
  keptReady: 'Kept ready',
  smartTitle: 'Keep next episodes saved',
  smartBody: 'Whenever your server is reachable, Matro saves the next unwatched episodes in order. Unwatched episodes are never removed.',
  smartKeep: 'Keep next unwatched episodes',
  smartRemoveWatched: 'Remove watched episodes',
  unavailable: 'Unavailable',
  readyBody: 'Saved on this device.',
  alertsOn: 'Enable browser alerts',
  alertsOff: 'Turn off alerts',
  alertsHint: 'Receive a Matro notification when a save finishes or fails.',
  alertsRequestHint: 'Receive a Matro notification when a title you requested is ready.',
  alertsBlocked: 'Notifications are blocked for this site in your browser.',
};

/** Title page states of the primary save button. */
export const SAVE_STATE_LABELS = { saving: 'Saving…', saved: 'Saved offline', unavailable: 'Unavailable' };

/** @param {string} name */
export const removeBody = name => `${name} will be deleted from this device. You can save it again later.`;
/** @param {string} name */
export const savingOne = name => `Saving “${name}”. Follow it under Saved.`;
/** @param {number} count */
export const savingMany = count => `Saving ${count} ${count === 1 ? 'title' : 'titles'}. Follow progress under Saved.`;
/** @param {string} title */
export const readyTitle = title => `${title} is ready offline`;
/** @param {string} title */
export const failedTitle = title => `Could not finish saving ${title}`;
/** @param {number} count */
export const capReached = count => `Storage cap reached: ${count} ${count === 1 ? 'episode was' : 'episodes were'} not saved. Free space or raise the cap.`;
export const CAPPED_ERROR = 'Storage cap reached. Free space or raise the cap to save this episode.';
/** @param {{keep: number, removeWatched: boolean}} rule */
export const smartSummary = rule => `Keep next ${rule.keep} unwatched${rule.removeWatched ? ' · Removes watched episodes' : ''}`;

/** @param {number | null | undefined} fraction */
export const preparingText = fraction => fraction === null || fraction === undefined
  ? 'Preparing on the server…' : `Preparing on the server · ${Math.round(fraction * 100)}%`;

/**
 * `{have} of {size} · {rate} · {time} left`; rate and time are left out until a speed is known.
 * @param {number} have @param {number} size @param {number} [speed] bytes per second
 */
export function transferText(have, size, speed = 0) {
  const rate = transferRate(speed);
  const left = rate ? ` · ${rate} · ${runtimeText(Math.max(1, Math.ceil((size - have) / speed / 60)))} left` : '';
  return `${formatBytes(have)} of ${formatBytes(size)}${left}`;
}

/**
 * The status of a save that is not transferring right now.
 * @param {{queued?: boolean, offline?: boolean, capped?: boolean, error?: boolean, paused?: boolean}} save
 */
export function waitingText({ queued, offline, capped, error, paused }) {
  if (queued && !paused && !error) return offline ? 'Waiting for a connection' : 'Waiting for a free slot';
  if (capped) return 'Waiting for space under the storage cap';
  if (error) return paused ? 'Download stopped' : 'Waiting to retry';
  return paused ? 'Paused' : 'Waiting to resume';
}

/** What the phone and the browser say about the account and the server connection. */
export const ACCOUNT_COPY = {
  signOutTitle: 'Sign out?',
  signOutBody: 'You will need your password to sign back in. Titles saved on this device stay here.',
  signOut: 'Sign out',
  savedServers: 'Saved servers',
  noServer: "Couldn't reach a Matro server at that address.",
  noServerHint: 'Check the address and that this device can reach it. A local address like 192.168.1.5:8484 needs the same network as the server.',
};

/** Movie requests: the same empty states and outcomes on every platform. */
export const REQUEST_COPY = {
  nonePending: 'Nothing pending',
  nonePendingHint: 'Requests you send stay here until they are handled.',
  noneWaiting: 'Nothing waiting',
  noneWaitingHint: 'Requests from the people you share with show up here.',
  noneHandled: 'Nothing handled yet',
  noneHandledHint: 'Handled requests are kept here for a while.',
  fresh: ' · New',
  remove: 'Remove',
};
/** @param {string} name */
export const requestHandled = name => `${name} marked handled.`;
/** @param {string} name */
export const requestDeclined = name => `${name} declined.`;
/** @param {string} name */
export const removeRequestLabel = name => `Remove request for ${name}`;

/** Subtitle files picked while offline wait here until the server can be reached. */
export const SUBTITLE_UPLOAD_COPY = {
  queued: 'Queued to upload when Matro reconnects.',
  retry: 'Retry upload',
  discard: 'Discard upload',
  fallbackName: 'Subtitle upload',
};
/** @param {number} count */
export const subtitleUploadsWaiting = count => `${count} subtitle ${count === 1 ? 'upload' : 'uploads'} waiting for a connection`;
