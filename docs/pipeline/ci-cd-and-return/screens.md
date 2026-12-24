# Screens: find subtitles

## Find subtitles (one dialog; opened from the details page and the player)
**For:** get a subtitle for this film or episode without leaving Matro.
**Layout:** existing `subtitleDialog` (browser, desktop) and the "Find subtitles" sheet (mobile). Heading with the title, for an episode also "S1 E3". Language picker, preset to the preferred subtitle language. The search runs at once on opening and again when the language changes. Results as plain rows, no cards: release name, language, a tag "Made for this file" for hash matches (first), "SDH" or "Forced" where it applies. Under the list a quiet "Search another title" that opens a text field, and "Add a file instead", the present upload.
Below everything a small "Subtitles provided by OpenSubtitles.com" with a link: their terms ask for it wherever people search.
**States:**
- searching: short text, list space kept, no jump
- results: one press adds; that row shows "Adding", the others are disabled
- added: the row says "Added"; from the player it is switched on at once; from details it will be on at the next play of that title, also when subtitles are off by default, and a notice says so; a title saved offline on this device gets it too
- no results: what was searched (title, year, language), the title field already open
- limit reached: when it frees up; the head account, when not signed in, also gets "Sign in to OpenSubtitles for more downloads"; all others get "Add a file instead"
- service unreachable or key refused: plain message and "Try again"; the head account also gets a link to the settings
- offline: says a connection is needed; adding a file still works
- old server without the feature: the entry behaves as before this change
**Small screen:** full-width sheet, rows at least 44 px high, long release names wrap to two lines.

## Title details
- Film: the present "Add subtitles" action becomes "Find subtitles" and opens the dialog. No second button.
- Series: each episode gets "Find subtitles" in the pattern the episode row already allows (a small secondary action, reachable by keyboard, does not start play). Not as a wall of buttons.

## Player, tracks panel
- "Find subtitles online" is always there when connected to a server that supports it.

## Settings, head account
- OpenSubtitles row: "Works without setup, 5 downloads a day for the whole server." Optional account for the head account's own downloads: user name, password, Sign in; signed in: name, downloads left today, Sign out. The API key field is removed.
