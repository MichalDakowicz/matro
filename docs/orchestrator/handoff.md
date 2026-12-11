# Matro handoff

Updated 2026-12-11. Goal: `goal.md` (visual audit, items in `audit-2026-12-09.md`). Branch `feat/visual-audit` (6367c8d), pushed, no PR yet.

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

## In flight
- e2e regression after the WTW merge: mnemo.spec.cjs:316, the watch layer stays open after the discovery action and Escape twice. Fix on `t3/wtw-esc-fix` (Sol).
- #32 edition chooser: `t3/edition-chooser-fixes` (4a1c8d3), Sol final review findings being fixed (Sonnet). Then user review at preview 5899.
- #46–55, #57 web/desktop player: `t3/player-audit` (5c26696), waiting on user verdict at preview 5999.
- Mobile player (#46, #49–52, mobile side of #47/48/54/57): `t3/mobile-player-audit` (Opus), plan first.
- #6 What to watch Android: `t3/what-to-watch-mobile` (958315a), Sol fixes in. Merge after the web fix, then phone check.
- Phone: last APK installed is versionCode 27 (8778e84). Next build needs 28; the user unlocks the phone by hand.

## Still to do (one prototype at a time, user approves each in the browser)
- Goal review, then PR into `main` (ask before merging). The next real release needs versionCode ≥ 27; app.json still says 24.

## Working rules learned this run
- Prototypes in the real app, opened in the browser, one screen at a time. No mockups, no radial backgrounds.
- Typography and positioning, not card-per-group.
- agy Claude weekly quota out until ~2026-12-16. Native Claude limit hit 2026-12-11; the user switched accounts. Max 2–3 native Claude at once.
