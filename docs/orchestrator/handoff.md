# Matro handoff

Updated 2026-12-09. Goal: `goal.md` (visual audit, items in `audit-2026-12-09.md`). Branch `feat/visual-audit`, pushed, no PR yet.

## Merged and reviewed
- #1, #19, #58 desktop window chrome: drag band, corner window strip, dock kept across rerender.
- #34 back/forward history (`packages/browser-ui/history.js`), Electron app-command.
- #23, #24, #61 queue and lists removed everywhere; show-only Up next (`packages/core/client/up-next.js`). Server still returns empty `queue`/`lists` for ≤0.9.4 phones. Stored rows untouched.
- #2, #3, #7, #8, #9, #10, #13, #31, #40, #56, #60 home, reel ratings, collections unstack/fold in place (user approved prototype).

- #15–18, #27, #35, #62, #63, #66 settings page web/desktop: typography over cards, settings search (user approved v3).

- #37, #38, #39, #43 Android Settings tab (was Profile), styled like web settings (user approved on the phone).
- #20–22, #25, #28, #29, #33, #41, #42, #44, #67 title page + episodes (user approved): ratings line, one Mnemo link, no Play on device on titles, no per-episode check, quiet Mark watched on films, tinted current episode.
- #11, #12, #14, #64, #65 browse/search (user approved): packed centred letter rail with pull bulge and centre-letter marker, search filters, focus rules.

## In flight
- Save offline modal + custom dropdowns + input centring (#26, #30, #59): prototype on port 5499.

## Still to do (one prototype at a time, user approves each in the browser)
- #68 near-end watched setting (Off / last 2 / 5 / 10 min, default 5, Settings → Playback, web + Android), What to watch page (#4, #5, #6), player (#46–55, #57 + Up next look), web history (#45), edition chooser (#32).
- Phone test APKs use versionCode 25 (the phone has 25 installed). The next real release needs versionCode ≥ 26; app.json still says 24.
- Phone pass for all Android items (phone allowed this run), then PR.

## Working rules learned this run
- Prototypes in the real app, opened in the browser, one screen at a time. No mockups, no radial backgrounds.
- Typography and positioning, not card-per-group.
- Codex is out until 2026-12-10 09:50. agy Claude ran out around 14:20 and was back by evening; native Claude hit its 5h limit once (reset 17:50). agy Claude's weekly quota ran out on 2026-12-09 evening (resets ~2026-12-16): Claude work goes to native Claude, max 2 at once.
