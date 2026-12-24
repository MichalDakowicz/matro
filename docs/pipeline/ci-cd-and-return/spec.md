# CI, CD, return to details, movie groups by year
**Goal:** Every push is checked, a merge goes live by itself, leaving the player always lands on the title's details page, and movies in a group run in year order.
**Not doing:** new sort controls, player redesign, Mnemo or Radar changes.

## Behaviour: return from the player (desktop, web, mobile)
- Every exit from the player (on-screen back, Escape, browser, mouse or Android back, "Back to library" in a failed or loading player, an automatic exit at the end) shows the details page of the title that was playing. This holds wherever playback began: Continue watching, details, search, grid, history, a remote start.
- Back from those details then goes to where the user was before (home, library, collection), once. No duplicate details entry in history and no way back into the closed player by pressing Back.
- After next, previous or autoplay, the details belong to the title playing at the moment of exit. A series episode returns to its series details.
- An item with no details page (a file from "Open with" that is not in the library) keeps the old behaviour.
- Reaching the end without autoplay keeps the browser player on its end frame, as today.
- A label or tooltip on the back control that names the library or home is corrected.

## Behaviour: movie groups
- Movies inside a group (a TMDB collection) are ordered by release year, oldest first, whatever sort the library uses. No year: last. Same year: by title.
- The groups' own position in the library keeps following the selected sort.

## Behaviour: find subtitles
- An OpenSubtitles search already exists in the player's tracks panel (desktop, web, mobile) but is hidden until a key is saved. Keep and extend it, no second system.
- "Find subtitles" is also on the details page: movies directly, series per episode. Pick a language, see results, one press adds the file, and it is there at the next play, for downloaded titles too.
- It is always visible. When search is not set up: the head account gets the way to set it up right there, other accounts are told who can. Never a dead end.
- States: searching, no results (with what was searched, and a way to change title or language), limit reached, service unreachable, added.
- No setup: Matro ships one OpenSubtitles.com key registered for the app (their staff confirm one key per application, with the app's User-Agent). Without a login that allows 5 downloads a day for the whole server, because downloads count per IP and key.
- OpenSubtitles' terms for integrators (13 October 2026) shape the rest. A found subtitle is only for the account that asked for it; files people upload themselves stay shared. Their credit line with a link stands wherever people search. Nobody is asked for an API key: the own-key field goes, and an env variable on the server can replace a blocked key.
- The head account can sign in with its own free OpenSubtitles.com account for 20 downloads a day of its own. Offered when the 5 are used up, not before. The login is never sent back to a client and never used for others.
- Not released before the app key is in.
- Search sends file hash and IMDb/TMDB id when known, plus title and year; hash matches come first, marked as made for this file.

## Behaviour: CI and CD
- CI on every PR and on `main` runs the project's real checks.
- A merge to `main` with green CI goes live on the server, is checked, and is undone when the check fails.

## Agreed with the user
- 2026-12-23: set up CI and CD per the pipeline; player always returns to details, never home or library; movie groups sort by year, not title.

- 2026-12-23: subtitle search means finding subtitles for movies from within the app, so nobody has to search Google for them. Not a search of spoken lines.
- 2026-12-23: end to end tests take far too long: remove the niche, unnecessary ones and speed up the rest.
- 2026-12-23: e2e test windows start unfocused and never steal the focus of the window the user works in.
- 2026-12-23: CD for the server was paused, then given the go-ahead: Matro joins the home server's deployer.
- 2026-12-23: releases of the apps go ahead. Automatic when a merge raises the version. The signing key never goes to GitHub. The release is a draft `v<version>`: GitHub's Windows machine adds the installer after green tests on `main`; one command on the PC builds the APK from clean code (`expo prebuild` first), signs it, adds it with `SHA256SUMS.txt` and only then publishes. One source for the version. Build, sign and publish are separate steps, the key only in the signing one, so the home server can take them over later.
- 2026-12-24: the home server takes them over now: it builds the unsigned APK with `scripts/release.sh` (arm64-v8a and x86_64), signs and publishes. No command on the PC. The version is raised only once the server is connected.

## Decided by me
- Group order is oldest first: it is the watching order.
- Android `versionCode` is derived from the version, so it cannot be forgotten.

## Risk
UI: low. CI: low. CD: high, production; the way back is written in the CD slice before it is built.

## Proof
- P1: play from Continue watching, leave by back control, Escape and browser Back: details each time (recording, screenshots).
- P2: play from details, leave: details, and one more Back gives the previous screen (recording).
- P3: series after moving to the next episode: series details (screenshot).
- P4: a group whose year order differs from its title order shows year order (screenshot, desktop and mobile width).
- P5: mobile app: exit logic covered by tests; a real phone pass is reported separately.
- P6: CI run green on the PR and on `main`.
- P8: a downloaded subtitle that vanished with the controls stays visible when they hide (before and after screenshots).
- P7: a merge appears live by itself; a failing version is undone (output).
