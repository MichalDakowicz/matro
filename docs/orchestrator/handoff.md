# Matro handoff

Updated 2026-12-09. Goal: `goal.md` (visual audit, items in `audit-2026-12-09.md`). Branch `feat/visual-audit`, pushed, no PR yet.

## Merged and reviewed
- #1, #19, #58 desktop window chrome: drag band, corner window strip, dock kept across rerender.
- #34 back/forward history (`packages/browser-ui/history.js`), Electron app-command.
- #23, #24, #61 queue and lists removed everywhere; show-only Up next (`packages/core/client/up-next.js`). Server still returns empty `queue`/`lists` for ≤0.9.4 phones. Stored rows untouched.
- #2, #3, #7, #8, #9, #10, #13, #31, #40, #56, #60 home, reel ratings, collections unstack/fold in place (user approved prototype).

## In flight
- Settings page (#15–18, #27, #35, #62, #63, #66), web/desktop: second redesign on `t3/settings-page-visual-redesign` (typography over cards, settings search). User reviews it in the browser on port 8591.
- Title page + episodes (#20–22, #25, #28, #29, #33, #41, #42, #44): prototype on port 5299.

## Still to do (one prototype at a time, user approves each in the browser)
- Android Profile/shell (#37, #38, #39, #43), browse/search (#11, #12, #14, #64, #65), save offline + custom dropdowns + inputs (#26, #30, #59), What to watch page (#4, #5, #6), player (#46–55, #57 + Up next look), web history (#45), edition chooser (#32).
- Phone pass for all Android items (phone allowed this run), then PR.

## Working rules learned this run
- Prototypes in the real app, opened in the browser, one screen at a time. No mockups, no radial backgrounds.
- Typography and positioning, not card-per-group.
- Codex is out until 2026-12-10 09:50. agy Claude ran out around 15:00 and resets roughly 4h later.
