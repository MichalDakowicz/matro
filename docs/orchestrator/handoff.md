# Matro handoff

Updated 2026-12-10. Goal: `goal.md` (visual audit, items in `audit-2026-12-09.md`). Branch `feat/visual-audit`, pushed, no PR yet. 52 of 67 audit items merged.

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

## In flight
- Sign-in page poster wall (user request, not in the audit list): branch `t3/sign-in-catalogue`, preview 5699. Public `/api/public/catalogue` snapshot + admin switch. Sol security findings being fixed.
- What to watch web page (#4, #5): branch `t3/what-to-watch`, preview 5799. Mobile #6 after approval.
- Full-run e2e flakes (sleep timer, featured reel, PiP, save-offline subtitles, downloads): branch `t3/e2e-flakes` on Sol.
- Phone pass of f54c4e9 (versionCode 26 test APK) on Hydrogen.

## Still to do (one prototype at a time, user approves each in the browser)
- Edition chooser (#32), player (#46–55, #57 + Up next look).
- Goal review, then PR into `main` (ask before merging). The next real release needs versionCode ≥ 27; app.json still says 24.

## Working rules learned this run
- Prototypes in the real app, opened in the browser, one screen at a time. No mockups, no radial backgrounds.
- Typography and positioning, not card-per-group.
- agy Claude's weekly quota ran out on 2026-12-09 evening (resets ~2026-12-16): Claude work goes to native Claude, max 2 at once. Codex is back.
