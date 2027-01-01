# Matro server

A self-hosted Matro: open one URL, sign in, and watch what the server owns. One **head
account** adds the films and shows; every other account can watch, keeps its own progress and
audio/subtitle choices, and can add subtitles to any title.

No separate database server. The web UI has a Vite build step. It needs Node 22.13 or newer (SQLite is built in) and
FFmpeg (bundled through `ffmpeg-static` unless you point to your own).

```bash
npm install                         # from repository root
npm run build:web
npm run start:server                 # http://localhost:8484
```

`npm run dev --workspace @matro/server` starts it on throwaway data with a few generated sample videos, to try the UI.

## First run

The head account is created from the command line on the machine that runs the server, never from
the web page, so nobody who finds the address first can claim it. Until it exists the web page only
shows this instruction.

```bash
npm run setup --workspace @matro/server  # or: node packages/core/server/cli.js setup
docker compose exec matro node packages/core/server/cli.js setup     # in Docker
```

It asks for a username and a password (hidden, twice), creates the head account, registers the
media folder (plus any `MATRO_LIBRARY` folders and `--library PATH` options) and scans them. For
scripts set `MATRO_PASSWORD` or pass `--password-stdin` and `--username`. There is only one head
account; `node packages/core/server/cli.js passwd USERNAME` sets a new password for any account (the way back in if
the head password is lost) and signs that account out everywhere.

From then on it is all in the browser:

- **Folders** (the dock's Folders page) – folders on the server machine, or files sent from your
  browser. Numbered episodes make a show, and `S01`/`Season 1` folders stay seasons. Scans skip samples, trailers, and extras.
  Folders rescan automatically after 15 seconds without filesystem events, with a five-minute limit on postponing a scan during a burst. They also rescan every 30 minutes and on demand. Unreadable or empty sources keep their catalog. A scan that would drop more
  than 25% of a folder (and more than one title) also keeps its existing titles. If you intentionally removed that much media, remove and re-add
  the folder to refresh it. Media files and uploaded subtitles are kept. Library folders cannot overlap.
- **People** (your profile page) – new accounts are made by the person joining: press **Create invite code**
  and send them the code (or the link next to it). It works once, expires after 7 days, and is shown only
  at that moment (the server keeps just a hash). They open the sign-in page, choose **Have an invite
  code?**, enter it and pick their own username and password, so you never see or set their password.
  You can revoke unused codes, reset a viewer's password or remove a viewer. `node packages/core/server/cli.js invite`
  makes a code from the server's terminal too. Viewers cannot add or remove titles or see server paths.

## Back up and restore server data

From the repository root, run these commands with the server's `MATRO_DATA` setting and
as the same OS user that runs Matro:

```sh
node packages/core/server/cli.js backup
node packages/core/server/cli.js backup /path/to/new-backup-folder
# Stop the server before restoring.
node packages/core/server/cli.js restore /path/to/backup-folder
```

With no folder argument, `backup` creates a timestamped folder under `MATRO_DATA/backups`.
SQLite snapshots accounts, sessions, library records, watch history, queues, manual markers,
uploaded subtitle text and account settings while the server is running. The command also copies
automatic markers, download settings and their encryption key, download job records, the data
folder's `.env`, and saved TMDB matches when present. Stop the server before backup if you need
the database and these separate files from the same point in time.

Keep the backup private and copy it to another disk. It contains password hashes and may contain
credentials and keys. Back up media files, including uploaded videos and subtitle sidecars kept
alongside media, plus any configuration outside `MATRO_DATA`, separately. Generated playback
and preview caches can be rebuilt.

`restore` refuses to run while Matro is using the data folder. It replaces the saved state and keeps
the previous database and settings in `MATRO_DATA/backups/before-restore-*`. To migrate to a new
host, mount media at the original paths, restore into the new data folder, and start the server.
Portable export and path remapping for desktop standalone libraries are follow-up work.

For Docker Compose, run the backup inside the running container. Run the restore in a one-off
container with the same data volume, while the service is stopped:

```sh
docker compose -f apps/server/docker-compose.yml exec matro node packages/core/server/cli.js backup /data/backups/my-backup
docker compose -f apps/server/docker-compose.yml stop matro
docker compose -f apps/server/docker-compose.yml run --rm matro node packages/core/server/cli.js restore /data/backups/my-backup
docker compose -f apps/server/docker-compose.yml start matro
```

The example assumes `/data/backups/my-backup` is a new directory for the backup and is already
available on the data volume at restore time. Copy the backup out of that volume for safekeeping.

## The interface

The Vite web app imports the browser UI from `packages/browser-ui` directly. Its HTTP/authentication/profile adapters live in `apps/web/web`. Server services live under `packages/core/server` and import shared download and metadata modules from the same core package. There are no vendored copies or synchronization scripts. Run `npm run build:web` after changing the browser UI; the server serves `apps/web/dist`.

Playback uses the same disk-backed preparation and encoder selection as desktop. Compatible files play directly, H.264 can remux, and other streams use a tested hardware encoder or bounded software fallback. Set `MATRO_VIDEO_ENCODER`, `MATRO_PLAYBACK_CACHE_GB`, `MATRO_MAX_TRANSCODES` or custom `MATRO_FFMPEG` / `MATRO_FFPROBE` paths on the host. Native apps authenticate media with bearer sessions; web apps retain HttpOnly session cookies. A disconnected media response is discarded safely.

Desktop-only features are hidden: SSH sources. Preludes can be set or removed by the head account. Intro/outro skip
detection also runs on the server in the background; the web player shows the
resulting skip buttons.

## What viewers get

- Their own progress, queue, continue-watching, watched marks, and the audio/subtitle language, delay
  and subtitle style the player remembers for each show or film. All stored per account.
- Subtitles from inside the file (SRT, ASS, WebVTT, MOV text; image tracks such as PGS are burned
  into the picture), plus subtitles any viewer uploads.
- Seek-bar hover previews and continue-watching thumbnails, rendered by the server from the video.

### Adding and labelling subtitles

In the player open **Audio & subtitles → Load subtitle file…**, choose an SRT, VTT, ASS or SSA file,
then set:

| Field    | Meaning |
| -------- | ------- |
| Name     | What everyone sees, e.g. "English (fan-timed)" |
| Language | Shown first in the track list |
| Type     | Full, forced only, or SDH / captions |

Uploads are converted to WebVTT once, stored in the database and shared with everyone who can open
that title. Non-UTF-8 files are decoded with the legacy code page of the chosen language (for example
Windows-1250 for Polish). The uploader and the head account can rename or delete a track from the
profile page; nobody else can.

## Playback

MP4/M4V/MOV/WebM with H.264/VP9 video and AAC/MP3/Opus first audio plays **directly** with range
requests. Everything else (MKV, HEVC, AVI, a different dub, image subtitles) is transcoded by
FFmpeg to H.264/AAC fragmented MP4 from the requested position. Each account runs one transcode at
a time and the server runs at most `MATRO_MAX_TRANSCODES` (default 4). Software transcoding costs
CPU; pre-converting a library to MP4 with AAC audio avoids it.

## Configuration

| Variable | Default | |
| -------- | ------- | - |
| `PORT`, `HOST` | `8484`, `0.0.0.0` | Listen address |
| `MATRO_DATA` | `server/data` | Database and caches |
| `MATRO_MEDIA` | `<data>/media` | Upload target, registered as a library folder |
| `MATRO_LIBRARY` | none | Comma-separated folders added to the library at start |
| `MATRO_WATCH_LIBRARY` | `1` | Set to `0` to disable rescans triggered by filesystem changes. Scheduled and manual rescans remain available. |
| `MATRO_TRUST_PROXY` | off | Leave off for direct access. Use `1` behind one trusted reverse proxy, or `cloudflare` for a protected Cloudflare Tunnel. |
| `MATRO_TRUST_PROXY_FROM` | unset | Comma-separated proxy addresses or CIDR networks allowed to supply forwarded headers. |
| `MATRO_MAX_TRANSCODES` | `4` | Concurrent transcodes |
| `MATRO_MAX_UPLOAD_GB` | `64` | Per-file upload limit |
| `MATRO_FFMPEG`, `MATRO_FFPROBE` | bundled | Use your own binaries |
| `MATRO_MNEMO_URL` | unset | Mnemo's Supabase base URL, such as `https://mnemo-api.dakowicz.xyz` |
| `MATRO_MNEMO_ANON_KEY` | unset | Mnemo's public Supabase anon key, required to enable account linking |
| `MATRO_MNEMO_WEB` | `https://log-mnemo.web.app` | Mnemo web address used for link approval and title pages |
| `MATRO_PUBLIC_URL` | unset | Required to start a Mnemo link. Use Matro's public HTTP(S) origin, such as `https://matro.example.com`. |
| `MATRO_OPENSUBTITLES_KEY` | unset | OpenSubtitles.com API key used instead of the one shipped with Matro. |
| `MATRO_OLLAMA_URL` | unset (fallback ranking) | Ollama base URL for What to watch. The optional Compose override defaults to `http://ollama:11434`. |
| `MATRO_OLLAMA_MODEL` | `gemma4:e4b` | Ollama model used to rank suggestions |
| `MATRO_OLLAMA_CONTEXT` | `8192` | Context size in tokens requested from Ollama. Use the size your other programs request for the same model, or Ollama reloads it each time they alternate. |

Linux file watching uses one inotify watch per directory. If Matro logs `ENOSPC` for a library
root, check the host's `fs.inotify.max_user_watches` limit. [Linux inotify documentation](https://www.kernel.org/pub/linux/docs/man-pages/book/man-pages-6.7.pdf#page=2563)

Inotify misses writes made by other clients on NFS or SMB shares. Docker Desktop bind mounts on Windows
or macOS can also miss host file events. These sources rely on the 30-minute rescan or a manual rescan
from **Folders**. [Linux inotify caveats](https://www.kernel.org/pub/linux/docs/man-pages/book/man-pages-6.7.pdf#page=2564) · [Node.js file watching caveats](https://nodejs.org/api/fs.html#caveats)

Each watched folder uses a thread from libuv's pool; on very large libraries or hung network mounts,
raise `UV_THREADPOOL_SIZE` or set `MATRO_WATCH_LIBRARY=0` and rescan by hand. If a watch stalls on an
unreachable mount, Matro releases it after a minute and retries on the next scan.

Viewers and the head account link their own Mnemo accounts separately. Matro sends TMDB
identifiers for its matched catalog and syncs completed watches and ratings for linked accounts.
Database backups contain Mnemo link tokens. If Matro unlinks while Mnemo is unreachable, use
Mnemo's Linked apps settings to revoke the connection there.
When Ollama is configured, Matro sends the requesting account's recent watch history, ratings
and candidate titles to that instance. What to watch falls back to local ranking when Ollama
is unavailable and can use configured TMDB recommendations for titles outside the library.
To reach an Ollama container named `ollama` on the external Docker network `ollama`, add the
optional Compose override. Start from the repository root.

```sh
docker compose -f apps/server/docker-compose.yml -f apps/server/docker-compose.ollama.yml up -d
```

Create the shared network with `docker network create ollama` if needed. The Ollama container
can keep its port unpublished on the host.

### Putting it on the internet

The supplied Compose file publishes port `8484` with proxy trust off. Before enabling trust,
restrict the Matro listener or set `MATRO_TRUST_PROXY_FROM` to the proxy addresses. For a
host proxy, publish `127.0.0.1:8484:8484`. For a tunnel container, put it on the Matro
Docker network and remove the published port.

With `MATRO_TRUST_PROXY=1`, Matro uses the last address in `X-Forwarded-For`. Configure
the proxy to append the actual client address as the last hop and overwrite `X-Forwarded-Proto`.
If using Cloudflare Tunnel, set `MATRO_TRUST_PROXY=cloudflare` in your Compose environment so
Matro uses `CF-Connecting-IP` for throttling. If the LAN port stays published, also set
`MATRO_TRUST_PROXY_FROM=<cloudflared container address or network>`. With either proxy
mode, Matro trusts `X-Forwarded-Proto: https` from an allowed source to mark the session
cookie `Secure`.

The server itself speaks plain HTTP. Disable proxy buffering for `/api/items/*/transcode` and
raise the body limit for `/api/admin/upload`.

A Docker image is provided: `docker compose -f apps/server/docker-compose.yml up -d` (edit the media mount first).

## Security notes

- Passwords are scrypt-hashed. Sessions are random tokens, stored hashed, and expire after 30
  days of inactivity or when a password is changed or reset.
- Every write needs an `x-matro` header. When present, `Origin` must match the server host.
  The cookie is `HttpOnly` and `SameSite=Lax`.
- Five wrong passwords lock the address and username pair for a minute, doubling after.
  Invalid invite codes have the same limit per address. After 20 failures in a minute across
  addresses, attempts for the affected username or invite endpoint incur a one-second delay.
  A valid password or code can still succeed from an address with attempts available.
- The account identity migration preserves server-side watch state and active sessions.
  Open the app once while online after upgrading to move existing offline saves and local
  progress to the new account scope.
- Viewers never see file paths; media is addressed by opaque ids and only through signed-in
  routes. The page is served with a strict Content-Security-Policy (no inline script, no
  third-party hosts, fonts bundled).
- The head account can read any folder on the machine through the folder picker. Run the server as
  a user that can only read what you intend to share.

## Tests

```bash
npm run test:server
```

Generates real media with FFmpeg and exercises setup, roles, catalog, ranges, transcoding,
embedded and uploaded subtitles (including legacy encodings), per-user state, uploads, session
revocation and throttling.

## Not here yet

HLS/adaptive bitrate, desktop remote-account linking, HDR-preserving transcoding and full native mobile administration remain future work. Expo native library/playback and hardware-aware disk preparation are implemented. Uploaded subtitles belong to one file; they are not copied to other episodes.

## Host downloads

The head account opens **Profile → Downloads → Open downloads**, or the Downloads dock item. Viewers cannot access download settings or APIs. Series and Anime display season downloads first, with individual releases available through **Search episode**. The server verifies season packs from The RarBg and prepares their magnets in qBittorrent 5.1+. See [Downloads](../../docs/downloads.md) for catalog and IMDb popularity settings. Downloads go to the server's media folder.

Download settings asks only for the qBittorrent username and password. The server operator supplies the address and destinations through MATRO_QBITTORRENT_URL, MATRO_DOWNLOAD_MOVIES and MATRO_DOWNLOAD_SHOWS; defaults are http://127.0.0.1:8080 and Movies/Shows under MATRO_MEDIA. These folders must be within the registered library (using the Docker path mapping when needed). Connect verifies credentials before saving. Browsers cannot override the address or paths. Standard viewers have no Folders, Downloads or edition-comparison controls, and the API rejects access to their management routes. Finished jobs rescan the library automatically. Removing a transfer keeps files. Preparation and automatic transient-error recovery continue while the server runs.

The data directory contains downloads.json, download-jobs.json and downloads.key. The Web UI password uses AES-256-GCM with the private key file (mode 600); back up these files together, restrict access to the data volume, and never commit them. The key is stored on the same host, so filesystem access must be protected. API responses never return the password or key.

For Docker with different library and qBittorrent paths, set MATRO_DOWNLOAD_PATH_MAP to a JSON object mapping qBittorrent roots to container roots, for example {"/mnt/media/Movies":"/library/Movies","/mnt/media/Shows":"/library/Shows"}. The container only needs read access to these mounts; qBittorrent writes the files. Both clients must see the same underlying files. Paths are checked against registered library folders after resolving symlinks.

Run npm run build:web before a Docker build to include the shared download backend and renderer. The server has no desktop edition-upgrade/favorite management yet.

Build Docker from the repository root: `docker build -f apps/server/Dockerfile .`. Compose uses that same root context. GPU access must be passed through to the container by the operator; the default image includes system FFmpeg and falls back to software if a usable encoder/device is unavailable.

## Movie requests

Viewers use **Request a movie** to ask for a movie, a series or one season of a series, with an optional release year, and see the status of their own requests: Waiting, Ready to watch or Declined. When TMDB is configured on the server, typing a title offers exact TMDB matches to pick from; without TMDB, or when no match is picked, the text is sent as typed.

The head account opens **Movie requests**, selects **Search releases** to open Downloads with the title filled in, and chooses a release to start a transfer. Use **Mark handled** when the request is resolved, or **Decline** to tell the requester it will not be added. When a library scan or a finished download brings in a title with the same name (and year, for movies), a matching pending request is linked to it and marked ready automatically. A series request is ready once any episode of the show appears. A season request needs that season in the library.

The requester is told when a request becomes ready or is declined: a toast on the web app the next time it loads the library, and an Android notification when alerts are enabled on their phone.
Viewers can remove their own requests. The head account can remove any request. Removal clears the request and its queued alerts.

In desktop server mode, requests are in the dock. From the local desktop library, select **Movie requests** to open your server in a separate Matro window. Enter your Matro server address if prompted, then sign in with your server account.

Android alerts use Firebase Cloud Messaging. Register the Android package in a Firebase project and place its `google-services.json` in `apps/mobile/` before generating the native Android project. Create a separate service account with the Firebase Cloud Messaging API Admin role. Set `MATRO_REQUEST_FCM_CREDENTIALS` to the path of that account’s private JSON key on the server. With Docker, mount the key read-only and use its path inside the container. Keep the private key out of the repository and Android build. [Firebase Android setup](https://firebase.google.com/docs/cloud-messaging/android/get-started) · [FCM server authorization](https://firebase.google.com/docs/cloud-messaging/send/v1-api)

On Android, use **Movie requests** (head account) or **Request a movie** (viewers) and **Enable phone alerts**. **Send test alert** shows sample request details. The head account gets a notification for each new request with the title, release year when supplied, and requester’s username. Viewers get one when their request is ready or declined. Tapping a notification opens the requests screen. Signing out revokes this phone’s registration.

## Database version

The database keeps the version of its schema (`PRAGMA user_version`). A newer Matro upgrades an older database when it starts, all of it or nothing. An older Matro refuses a database that a newer one changed and leaves it as it is. Going back then needs a backup from before the update. Raise `SCHEMA_VERSION` in `packages/core/server/db.js` with every schema change.

## Automatic deploys

`compose.yml` and `.env.example` in the repository root and `scripts/deploy.sh` describe the author's own server. A deploy program builds the image with the build argument `DEPLOY_COMMIT` and runs `scripts/deploy.sh activate` there. It stops Matro, copies only the database, starts the new version and asks `/version.json` for its commit, first on the server and then at `MATRO_PUBLIC_URL` through the tunnel. If that fails, the database and the version before come back. Until then Matro answers every other request with 503. The marker is the folder `deploy/before` in the data folder, which no other setup makes.

Unless it is paused, the program takes the newest green commit on `main` by itself, also when it changes only docs. A swap takes a few seconds and waits while somebody is watching, uploading or saving a copy for offline, or while media is being prepared: then nothing changes and the program tries again every minute, for as long as it takes. A player that was paused or lost holds it back for at most ten minutes, a transfer that broke off for two. Only `scripts/deploy.sh` can ask Matro this, through a socket in the data folder and not through any address. A Matro that is down or does not answer does not hold back its repair. To roll back or repair without waiting, run `touch <data>/deploy/now` as the user who owns the folder, just before the command or while it waits: the next run within ten minutes interrupts whoever is watching, and uses the file up. This is the only way that server is updated. Do not build or start Matro there by hand: the program would not know that version. Its commands (`status`, `pause`, `resume`, `rollback`) are described where the program lives.

When the version before cannot be reached from outside either, that is not up to the new version. The script then says so with the words `Another deploy is running`, on which the program waits a minute and tries again, or takes a newer commit.

An image holds the libraries of the NVIDIA driver that was loaded when it was built. After a driver update of the host an older image is refused, also by a rollback: deploy a new build instead.

### The first deploy

A setup made by hand must be described first, or the deploy is refused because there would be no way back. As the user who owns the data folder:

1. Make the folder `<data>/deploy/by-hand` with mode 700 and put a `compose.yml` in it: the one in use, with `name: matro`, without `build`, with the image that runs now, and with absolute paths for all mounts. `docker compose -f <file in use> config` prints it that way, with the secrets filled in; only `build` has to go. Files that `env_file` names go beside it.
2. `docker compose -f <data>/deploy/by-hand/compose.yml config --quiet` must say nothing. Keep the image: tag it, so that no cleanup takes it.
3. Write the absolute path of that folder into `<data>/deploy/current`.

### Back to a setup by hand

Pause the deploy program first. When `deploy/before` exists, stop Matro, put its `matro.db`, `matro.db-wal` and `matro.db-shm` back in place of those in the data folder, removing any it does not have, then move the folder away. Then start the other setup.

`bash scripts/verify-deploy.sh` proves the script against a local Docker with throwaway data, including kills at random moments.

## NVIDIA streaming on the server

Receiver apps request media from the Matro API. Compatibility encoding, prerendering and the prepared-file cache run on the server; the receiving app plays the resulting stream. Compatible media still uses direct play or remuxing to avoid unnecessary encoding.

The `Dockerfile` in the repository root packages NVIDIA compute, decode and encode libraries inside the Matro image. They must match the driver the host has loaded: the build reads that version from the kernel and gets the Ubuntu 26.04 server-driver packages for it from Launchpad, which keeps superseded versions. On a machine without an NVIDIA driver the image is built without them and encodes in software. It uses only `/dev/nvidia0`, `/dev/nvidiactl` and `/dev/nvidia-uvm`, runs the app as `node`, and requires no privileged container or host Docker runtime modification.

For the standard repository Compose deployment, run from the repository root:

```sh
docker compose -f apps/server/docker-compose.yml -f apps/server/compose.nvidia.yml up -d --build --no-deps matro
```

When the host loads another driver, build again with `--no-cache`, because Docker does not see that change. `MATRO_NVIDIA_PACKAGE_VERSION` (for example `595.91.07-0ubuntu0.26.04.2`) and `MATRO_NVIDIA_DRIVER_BRANCH` (for example `595-server`) choose the packages by hand, to build for another machine or another branch.

Validate the actual image's streaming cache with `scripts/verify-server-gpu.cjs` mounted into the container and run with Node from `/app`. It generates its own short media fixture and checks that the completed preparation used `h264_nvenc`, rather than silently accepting a software fallback. It does not read library files or modify watch progress.

Desktop receiver mode: `npm run start:receiver -- https://matro.example.com` or launch Electron with `MATRO_SERVER_URL`. This starts the server-backed UI and does not start desktop FFmpeg/SSH preparation. The regular `npm start` desktop mode still processes local and SSH sources locally.
