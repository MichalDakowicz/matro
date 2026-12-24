# End to end tests removed on `ci/checks` (commit 91e8049b)

From 138 tests in 18 files to 57 in 15 (3 of the 4 SSH tests stay skipped without `MATRO_TEST_SSH`).

"Unit" means a test in `tests/*.test.cjs`, `apps/server/test` or `apps/mobile/src/lib` checks the same rule. The mobile ones test the phone's copy of a rule, not the browser code, and are only named where noted.

| File | Removed test | Reason |
|---|---|---|
| desktop | movie in progress renders poster bar and time left | layout |
| desktop | time left uses probed length over a stale one | unit (playback) |
| desktop | first probe saves file length before a checkpoint | niche; persistence covered by the main playback flow |
| desktop | window chrome: drag band, controls strip, dock | CSS and pixels |
| desktop | restored window: band drags, corner strip, scrollbar | CSS and pixels |
| desktop | featured reel starts on a different title | cosmetic |
| desktop | picture-in-picture keeps playback and progress | niche |
| desktop | metadata language updates grid title and poster | unit (metadata language) |
| desktop | bitmap subtitle selection, delay, Off | unit renders PGS/DVD with seek and delay; track selection covered by the main flow |
| desktop | automatic markers retry, appear and skip | unit (segments); skip-pill covers the button |
| desktop | idle scanning prioritizes Continue watching | unit (scheduler) |
| desktop | scanner stays active in gentle mode | unit (scheduler) |
| desktop | leaving during an outro marks watched | completion unit; near-end covers leaving |
| desktop | a seek while paused is saved | same save path as "position is saved when leaving right after a seek" |
| desktop | mouse leaves no focus ring | CSS |
| desktop | any file can be a show prelude | unit (prelude) |
| desktop | click on the picture pauses under gradients | niche layering check |
| desktop | loaded subtitle copied next to the video | unit (copy and listing) |
| desktop | next episode preloaded near the end | speed nicety; Up next flow stays |
| desktop | removing the last file removes its title | niche; folder watching stays |
| desktop | audio delay independent of subtitle delay | unit (delay filter) |
| desktop | default audio and subtitle preferences apply | unit (track preferences) |
| desktop | sleep timer and Media Session | niche |
| desktop | empty watch history and spoiler-safe rows | copy |
| desktop | local settings page sections and close | layout |
| desktop | player keeps speed, stops at ends of a show | niche; settings persistence covered elsewhere |
| desktop | mouse back and forward | duplicate of the web history test |
| desktop | settings search | niche |
| downloads | IMDb ranking and anime preview | unit (ranks, anime ranges) |
| library | search filters, focus, letter rail | letter rail visibility; browsing covered by desktop sorting and library states |
| mnemo | expired or claimed code | unit (server link restart) |
| mnemo | Mnemo button only when linked | niche |
| mnemo | Mnemo link opens a title | niche routing |
| mnemo | 16 What to watch tests (calm wait, cancel on first open, viewer fallback, failure retry, Cancel, Start over, superseded request, fading buttons, owned-only focus ring, audio-only Home, Back per visit, close mid-spin, request suggestion, and others) | one What to watch flow stays; fallback, caching and abandoned requests are server unit tests; the rest is animation, focus and copy |
| mnemo | key grammar and superseded lookups | niche |
| mnemo | season rating controls include synced seasons | unit (mobile season list) |
| mnemo | featured reel shows your rating | copy |
| mnemo | TMDB and rating fold into one line | layout |
| mnemo | long description More toggle | layout |
| player-panels | player panels: icon, quality menu, long subtitle lists, row widths (317 lines) | mostly layout and focus; track selection, quality and resume covered elsewhere |
| save-offline | dropdown keyboard and mouse; Escape closes it first; label, disabled options | dropdown component details |
| save-offline | one-track file leaves out audio choice | niche |
| save-offline | server without api 3 gets one audio track | unit (mobile only) |
| save-offline | 4K offers 1440p | niche |
| series | separate searches and series filters | unit (series) |
| upgrades | higher resolution download keeps the original | unit (upgrades) |
| web-network | Auto picks a capped stream on a slow link | unit (automatic quality) |
| web-network | confirmed progress refills smart saves | unit (offline store) |
| web-network | uploads settle on rejection, abort, timeout | niche |
| web | picture-in-picture | niche |
| web | local title, artwork and plot without TMDB | unit (server) |
| web | sign-in wall of posters (134 lines) | cosmetic; sign-in covered by other web tests |
| web | download marks a request handled | the request flow test stays |
| web | open library picks up a catalog change | unit (server revision and watching) |
| web | season marked watched in one request | desktop covers the flow; unit covers the batch |
| web | director's cut season tab | unit (season groups) |
| web | profile opens watch history | duplicate of the desktop history test |
| web | dock visible on every page | layout |
| web | settings column and "/" focus | layout |
| web | offline with nothing saved empty state | copy |
| web | manual episode sections | unit (server markers) |
| web | show page at phone size | layout |
| web | smart offline settings by keyboard and reload | unit (smart settings); batch resume stays in web-network |
| web | editions share a TMDB match | unit (metadata) |
| web | TMDB collections tile | unit (mobile only) |
| web | OpenSubtitles search saves a track | unit (server) |
| web | head account sets a show prelude | unit (server permissions) |
| web | phone size: status taps, Back, error buttons | layout |

## No longer covered end to end

Window chrome and drag areas, picture-in-picture, player menus and their layout, the letter rail, phone-width layouts, the sign-in poster wall, collections, preludes, manual skip markers, online subtitle search, automatic marker scanning, sleep timer and Media Session, series download search, quality upgrades, most What to watch behaviour, live library refresh.

## Changed, not removed

"A receiver plays saved media during an outage and syncs offline changes" no longer closes and restarts the app for the outage; it reloads the window. No longer covered: a cold start of the desktop receiver with the server down. Reason: under Playwright a start with the service worker already installed sometimes never shows a window (about 1 in 4 on Linux). 30 starts of the same profile without Playwright attached all reached the server and went on.
