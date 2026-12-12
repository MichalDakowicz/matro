# Matro handoff

Updated 2026-12-12. Goal: `goal.md` (visual audit, items in `audit-2026-12-09.md`). Branch `feat/visual-audit` (db8adc5f), pushed, PR into `main` open. Every audit item (1–68, no 36) is merged.

## Merged and reviewed
- #1, #19, #58 desktop window chrome: drag band, corner window strip, dock kept across rerender.
- #34 back/forward history (`packages/browser-ui/history.js`), Electron app-command.
- #23, #24, #61 queue and lists removed everywhere; show-only Up next (`packages/core/client/up-next.js`). Server still returns empty `queue`/`lists` for ≤0.9.4 phones. Stored rows untouched.
- #2, #3, #7, #8, #9, #10, #13, #31, #40, #56, #60 home, reel ratings, collections unstack/fold in place (user approved prototype).
- #15–18, #27, #35, #62, #63, #66 settings page web/desktop: typography over cards, settings search (user approved v3). Empty-search column collapse fixed (5e09102).
- #37, #38, #39, #43 Android Settings tab (was Profile), styled like web settings (user approved on the phone).
- #20–22, #25, #28, #29, #33, #41, #42, #44, #67 title page + episodes (user approved).
- #11, #12, #14, #64, #65 browse/search (user approved).
- #68 near-end watched (Off / 2 / 5 / 10 min, default 5 on for everyone: say so in release notes).
- #45 web watch history page like mobile (user approved).
- #26, #30, #59 save offline dialog, custom dropdowns, page inputs, multi-audio saves and a 1440p save tier (both gated on server `api` 3, so the server must be deployed with the app).

- Sign-in poster wall (user request): merged 8ad92b9 + follow-ups 8ed8d16. Public catalogue snapshot, admin switch (release notes: public by default).
- Dock stays on back-arrow pages (user request): merged 9f617a9.
- #4, #5 What to watch web (user approved): merged 6367c8d.
- e2e flake fixes 5894c78; Android phone-pass fixes 8778e84.

- WTW Escape fix (mnemo.spec.cjs:316): merged 8fb6f57.
- #6 What to watch Android: merged 68b3de54, checked on the phone.
- #46–55, #57 web/desktop player (user approved): merged 23dd9968. Shared `morph.js` patches menus in place (no flash, no scroll reset).
- Mobile player (#46, #49–52, mobile side of #47/48/54/57, user approved on the phone): merged ed2251ec. Up next is a bottom sheet in portrait, full height in landscape.
- #32 edition chooser (user approved): merged b8e01a8f. Movies parse exactly as v0.9.4 (`tests/release-compat.test.cjs`, empty allow-list); episodes group by show + season + episode code. `{edition-…}` tags are new.
- Player keys (user request): merged a459f653. Arrows, Space, M, C and F always drive the player; Skip pill always visible, dim when nothing to skip.

## Still to do
- Phone pass fixes (episode name kept when an edition is picked, season mark counts episodes, seek row labels): merged db8adc5f, rechecked on the phone (APK versionCode 30 from C:\matro-pt-int).
- Final suites at a459f653: core 220/0/1 skip, server 147, mobile 461, typecheck clean, e2e 133/0/3 skip. Phone pass at a459f653 and recheck at db8adc5f passed.
- Merge the PR into `main` only when the user says so. Release notes: near-end watched default 5 min on for everyone; server must be deployed with the app (api 3 + `episodeEditions`/`editionPrefs`) for multi-audio, 1440p and editions; sign-in wall public by default with an admin switch; next release needs versionCode ≥ 30 (app.json still says 24).
- Cleanup: remote branch `t3/phone-int`, preview servers 5999/5899.

## Working rules learned this run
- Prototypes in the real app, opened in the browser, one screen at a time. No mockups, no radial backgrounds.
- Typography and positioning, not card-per-group.
- agy Claude weekly quota out until ~2026-12-16. Native Claude limit hit 2026-12-11; the user switched accounts. Max 2–3 native Claude at once.
