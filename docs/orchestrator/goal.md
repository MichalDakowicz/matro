# Visual audit and fixes

Approved 2026-12-09. Source: the user's 66-item audit list (items 1–67, no 36). The list is
kept verbatim in `docs/orchestrator/audit-2026-12-09.md`.

Desktop and web are one UI (`packages/browser-ui`). Web adds the server-mode extras
(profile, Mnemo, offline saves, requests). `[D]` items are desktop-only window chrome.
`[W]` items apply to desktop as well unless they concern a server-mode extra. Mobile
(`apps/mobile`) follows web/desktop. The one exception is the watch history (#45), where
web copies the mobile design.

Decisions:
- The movie queue and lists are removed completely: UI, client code and server routes.
  Shows still play the next episode. The player shows an **Up next** panel for shows,
  with the season, built from episode order rather than a stored queue. Stored rows are
  left in the database. Nothing is dropped.
- Phone testing over USB is allowed for this run (user, 2026-12-09).
- Every new or reworked screen plan goes to the user before it is built.

## Done when

- [x] **Works.** Every item behaves as described on the platforms it applies to. Removed
  features (the movie queue, lists, the watched tick, Play on device on the title page,
  the duplicate Mnemo button) are gone from every UI. Shows get Up next. Director's cuts
  ask which version to play. Browser and mouse back/forward move through the web app's
  history.
- [x] **Looks.** New and reworked screens follow Matro's look (design/*.dc.html,
  styles.css, the cache prototype for window controls), each one from a plan the user
  approved. Checked by screenshot at desktop and 375px in both themes, and on the phone.
- [x] **Feels.** Keyboard paths work. The collection unstack/restack, the ratings reveal,
  the slot spinner and the lazy letter rail animate on `cubic-bezier(.2,.75,.15,1)` and
  respect reduced motion. The mobile carousel turns smoothly.
- [x] **Holds up.** Core, server, mobile, mobile typecheck and Playwright suites pass, with
  tests for the new logic (edition choice, routing, Up next). No stored data is destroyed.
- [x] **Shipped.** All of it is on `feat/visual-audit`, in one PR into `main`.
  Since 2026-12-24 the server is deployed from a green `main` (`apps/server/README.md`,
  "Automatic deploys"). Releases follow a raised version (`docs/releasing.md`).

All five bars met 2026-12-12 on `feat/visual-audit` db8adc5f: every item merged and user-approved, suites green (see handoff.md), phone pass and recheck passed. Deployed with 0.10.0.
