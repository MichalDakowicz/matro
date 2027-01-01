# Instant What to watch

**Goal:** opening What to watch and pressing Re-roll answer at once from sets prepared in the background, and the model that prepares them works on the author's server again.

**Not doing:** schema changes in `db.js`; removing the Docker Ollama or tuning the system one (the homeserver chat decides); a new app version.

## Behaviour
Slice 1, the model:
- The author's server reaches the Ollama that runs on the host itself, through `host.docker.internal`, by default. No private address in the repo. `MATRO_OLLAMA_URL` still overrides.
- A background run may take 60 s, a live one 30 s (the clients give up after 35 s).
- The context size is a setting, `MATRO_OLLAMA_CONTEXT`: 8192 as before for everybody, 32768 in the author's `compose.yml`, so the model is not reloaded between Matro and the dashboard.
- A live request does not wait behind a background run, of any user: the background run is abandoned and comes back later. An abandoned run never saves a fallback.

Slice 2, the stock:
- Up to 3 unseen sets per user are kept ready, besides the set last shown. They are made one after another in the background for users active in the last 14 days.
- Sets made in the background share no title with the other fresh sets, nor with what this visit has already shown.
- A visit is 30 minutes since a set was last shown. Opening within a visit shows the last shown set again; opening later takes the next set from the stock. Re-roll always takes the next one.
- Showing a set from the stock uses it up, and a replacement is made in the background.
- Titles finished, gone from the library, or excluded by the client are filtered out when a set is served. The set with the most picks left wins, fresh before stale. With nothing left the server asks the model live, as today.
- A rating, a finished title, a library or watchlist change, and an age of 6 h make the stock stale, not empty: stale sets are still served and are replaced one by one. Unlinking or any other `discard` empties it.
- Small library: when nothing is left to suggest, the filling stops until something changes or 6 h pass. No loop of empty runs.
- Model or TMDB down: a degraded set is kept only when there is room and never pushes out a good one. Retries keep the present back-off (30 s doubling to 30 min); using a set up does not shorten it.
- Opening with an empty stock shows the last shown set if picks are left in it, rather than wait.
- "This can take around seven seconds." does not flash when the answer is instant (web, desktop and mobile).

## Agreed with the user
- 2027-01-01: a couple of suggestion sets made while the user is away, so nobody waits; a used one is regenerated.

## Decided by me
- Stock lives inside the JSON of `watch_suggestions.result`: the last shown set stays at the top level, so old code can read a new row and new code an old one. No migration, and a rollback works.
- 3 sets: about 30 s of GPU per refill, more than anybody re-rolls while one is being made.
- Opening again within a visit repeats the set: somebody who looked at one pick and came back wants the other two.

## Risk
High: `compose.yml` is the author's production server and goes live on merge. Way back: revert the PR; the deployer then puts the old version up. If the new address does not answer, users get the fallback ranking, which is what they have today.

## Proof
- P1: the merged `compose.yml` passes `docker compose config` and resolves `host.docker.internal` (output)
- P2: after the deploy, a background run on the server saves a set with `source: ollama` (output or the app)
- P3: with a model that takes 8 s and a full stock, opening after a visit and two Re-rolls each answer under 300 ms with no title twice, and the stock is full again afterwards (output)
- P4: the same in the web UI: open, Re-roll, Re-roll (recording)
- P5: an old-format row is served and grows a stock; a new-format row is readable by the code on `main` (output)
