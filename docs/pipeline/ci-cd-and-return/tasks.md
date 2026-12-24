---
status: done
---
# CI, CD, return to details, movie groups by year
## Now
Everything is merged and live (2026-12-24). The server follows `main` by itself; a deploy waits while somebody watches. A revert across a database change does not go back: repair forward with a new commit.

Before the first version bump, the user: the server's `release` entry (`after: matro`, docs/releasing.md) and "Release immutability" on in the repo.
Not proven: a user's sign-in and playback on the server, the automatic way back there, a real merge waiting for a real viewer; the captions fix (5) on a real screen; the "Added to…" notice after autoplay on a phone; a real release.
## Slices
- [x] 1. Return to details + group year order; covers P1-P5; PR #121
- [x] 2. CI workflow; covers P6; PR #118 (checks 1m18s, e2e 8m)
- [x] 7. Fewer and faster e2e tests (user, 2026-12-23), same PR as 2: 138 to 57, removed-tests.md
- [x] 8. Flaky e2e and two app bugs behind it; PR #124, 0 of 240 repeats fail
- [x] 3a. Matro meets the deployer's compose contract; PR #120
- [x] 3b. Join the server's deployer; covers P7; PR #123, #125; three watched deploys, then resumed
- [x] 5. Downloaded subtitles vanish when controls hide (user, 2026-12-23); PR #119
- [x] 6. Automatic releases (agreed, see spec); PR #122
- [x] 4. Find subtitles: core, browser, desktop, mobile; PR #126; phone pass 11 of 12, the twelfth fixed
