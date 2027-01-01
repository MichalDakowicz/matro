# Later

- [ ] Player: "The media service stopped responding. Check the connection" points at the wrong cause, when the film's file was removed from disk.
- [ ] Find subtitles: the desktop app saves a found file next to the film, so all accounts see it, when a Matro server shares the same folder.
- [ ] Find subtitles: a found subtitle does not load, when the phone app is 0.8.2 or older.
- [ ] Web progress: another device shows the old position, when saving failed for a moment and the tab stays open (the queue is sent only at the next library load).
- [ ] Find subtitles: "Added" is forgotten, when the search is opened again; the desktop app without a server would then save a second copy.
- [ ] Find subtitles: the search closes by itself, when it is closed and opened again within milliseconds (`history.js`, the pending step back).
- [ ] Track choice: an older pick made offline replaces a newer one from another device, when the offline device reconnects (`track-preferences.js:43`; needs the time of each pick).
- [ ] Track choice: a pick made offline is dropped without a word, when sending it fails five times (`track-preferences.js:47`; drop by age as well).
- [ ] Library: loading after a reconnect took over 5 s, when the added-subtitle test ran (seen twice, not in 140 repeats, cause unknown).
- [ ] Find subtitles: a found subtitle is called "Polish · file · File next to video" without its release name, when the desktop app has no server.
- [ ] Desktop app: the console logs "An unknown error occurred when fetching the script", when it is connected to a server (not traced).
- [ ] Player: a converted film stops with "Couldn't play this file" and "Try again" starts near 0:00, when the server is away for 3-4 s (`recover()` in `packages/browser-ui/app.js`).
- [ ] Home server deployer (ci-cd): the page says "stuck" and advises removing the lock, when a deploy waited over 60 min because somebody watches (`web/public/app/deploys.js`, `cd/README.md`).
- [ ] Server deploys: a stuck disk holds them back until Matro restarts, when a remux hangs (no time limit, `packages/core/playback/cache.cjs:201`).
- [ ] Player: a paused film stays on "Preparing playback", when the server has no free place for another stream (`recover()` in `app.js` ignores errors while paused).
- [ ] Movie groups: the group tile looks like a single poster, when the mouse is not over it (stacked edges show only on hover).
