# Matro — product and implementation overview

## Direction

Matro is an open-source media library and player for people who own their media. The long-term system stores movies and shows on a self-hosted server and lets desktop, web, and mobile apps connect to it easily. The desktop app also stands on its own as a modern, comfortable alternative to VLC: open a file and watch it without setting up infrastructure or signing in.

**Current structure:** desktop (Electron), web (Vite), native mobile (Expo), and server now share one npm-workspaces repository. Application services live in `packages/core`, browser UI in `packages/browser-ui`, and platform UIs/entry points in `apps`. The mobile player uses expo-video and native screens. See [README.md](README.md) for current playback preparation, hardware encoder selection, limits and commands. Desktop can still run locally without a server.

## Design foundation

- `design/Library.dc.html`: padded dark surfaces, a rounded sidebar, library search, continue-watching hero, title cards, folders, and an episode drawer.
- `design/Main.dc.html`: embedded video, restrained warm-white controls, track/subtitle panel, seek bar, and a separate queue with autoplay.
- `design/Logos.dc.html`: the supplied play-and-seek-bar vector mark, used in the title bar and Windows app/installer icons. The sidebar omits repeated branding, and the title bar uses a medium-weight Matro label without a Desktop suffix. `assets/icon.svg` is the app-icon source; `npm run icons` regenerates PNG and multi-resolution ICO assets through Electron.

The implementation carries those layouts and colors into a responsive desktop window. The initial library is honestly empty; fictional films from the design previews are not imported. A CSS landscape introduces the empty library. Titles use TMDB artwork when credentials are configured (see below) and generated typography covers otherwise. The desktop window has native minimize, maximize, close, and fullscreen actions.

## Current desktop features

### Library

Users can add local or mounted network folders, open multiple files, or drop files into the window. Folder scans recurse without following directory symlinks. Rescan updates available folders and reports unavailable roots without erasing their catalog; desktop and server also watch library folders and rescan on changes. Removing a folder removes its entries from Matro only; it never deletes media on disk.

Folder scans identify shows by numbered episodes and skip samples, trailers, and extras. Collection roots such as Media, Shows, and Movies are traversed into individual title directories. Nested S01/S02 or Season 1 folders remain seasons of the parent title. Folder identity keeps equally named shows in different directories separate. Season and episode numbers come from S01E02/1x02 filenames, season directories, or chapter/episode numbers. Unnumbered show files follow the highest numbered episode in their season in natural filename order. Any file, whatever its name or folder, can be picked as a show's prelude from the Episodes panel (Add prelude…): it plays first as episode 0 of the first season, is labelled Prelude, survives rescans, and can be changed or removed. On the server, several files of one movie in a folder (cuts such as Director's Cut or Extended, or encodes such as 1080p and 2160p) form one movie with editions instead of a show; web, receiver and Android show an Editions picker on the movie page, and playing one edition never marks the others watched. The upgrade/compare action exists only in desktop standalone. Audio files remain under Music and do not affect video grouping. Individually opened files retain filename-based classification. The Windows installer registers Matro under **Open with** for supported video and audio extensions. Local mode plays the file in the existing instance when possible, and receiver mode ignores file opens. The title page exposes file location, playback, and queue actions. File IDs, watch progress, and queues remain stable across rescans.

Desktop, web and Android share the library rules and wording. Movie and show pages filter by watch status and genre and sort by A–Z, Recently added, Year or Rating; movies can also be limited to those under 40 minutes. A title-sorted grid of 30 or more entries has an A–Z jump rail (not on Android TV). Search matches titles, people and file names, lists matching files, has an Unwatched filter and keeps six recent searches. Title pages mark a movie or episode watched or unwatched, a show's season or whole run, and everything before an episode. Watch history lists what was played, for the last 7 days, the last 30 days or all time.

The queue shows what is left to watch, keeps watched entries dimmed, and offers Clear watched and Clear all (with a confirmation). Playing an episode puts its show's run first and keeps the other queued titles; playing a movie that is not queued appends it. After an episode, the same show's next queued episode comes first, then the first unwatched queued title outside that show. The browser UI has Queue in the dock; Android reaches it from the Server tab and the player.

Web, the desktop receiver and Android save movies and episodes for offline playback, two downloads at a time; the standalone desktop has no offline saves.

### Movie browser and downloads

Downloads adds an optional, explicit movie, series and anime search and release picker (YTS, TVmaze/EZTV and Nyaa, plus Prowlarr indexes when configured).
Users configure independent qBittorrent Web UI destinations for This PC and Server,
each with its own credentials and save folder, then select where a release goes.
The main process performs requests, encrypts saved passwords using OS storage,
and polls client progress while the page is visible. CineCLI supplied the reference
flow; no CineCLI or Python runtime is needed. Playback does not depend on a torrent
client. Completed downloads enter the library through folder import and rescan.
See [docs/downloads.md](docs/downloads.md) for setup and boundaries.
Web and Android offer the same search and release picker to the head account, with the server doing the work.

### Playback

FFprobe reads real streams, duration, and chapters. FFmpeg decodes the selected input and serves H.264 video/AAC stereo audio as fragmented MP4 over an ephemeral loopback HTTP port. Electron's video element displays that stream within the player UI. Seeking inside buffered media uses the video element; seeking elsewhere starts FFmpeg at the requested position. Audio selection also restarts at the current position.

Recognized import extensions include MKV, MP4/M4V, AVI, MOV, WebM, FLV, WMV, MPG/MPEG, TS/MTS/M2TS, VOB, OGV, 3GP, MP3, FLAC, WAV, AAC, M4A, OGG, Opus, WMA, AIFF, and ALAC. Actual decoding depends on the bundled FFmpeg build and the file's codec, not just its extension. The file dialog also offers an all-files view, though imports currently use the extension allowlist.

On web touch screens and Android a double tap on the left or right third of the picture jumps 10 seconds. Controls include pause, seek, 10-second jumps, volume/mute in 5% steps (boost up to 150%; the browser UI uses a Web Audio gain stage), playback speed (0.5, 0.75, 1, 1.25, 1.5 or 2×), the time remaining, fullscreen, previous/next queue entry, and chapter jumps. Progress is persisted periodically, on pause/navigation (including mid-seek, before the new stream starts) and before the window closes. In the last 45 seconds of an item, or once its outro starts, the next queue item is prepared: tracks are chosen and its stream is prepared ahead (the browser UI also buffers it in a detached video element), so autoplay and Next start it sooner. A track change discards the preload. Completed titles restart from the beginning. Queue state, autoplay, and volume survive restarts.

Hovering the seek bar displays a source-frame thumbnail and a target timestamp to tenths of a second. In the browser UI, thumbnail requests are debounced and times snap to steps of at least 2 seconds (1/600 of longer files), with up to 600 frames cached in memory; the desktop cancels obsolete decoder work. Android asks the server for frames in two-second steps. Audio-only items show the timestamp without a thumbnail. Preview failure leaves seeking available.

Fullscreen removes the title bar, window padding, and rounded player frame, expanding the video stage to the entire display while preserving the source aspect ratio. The queue is hidden on entry and can be opened as an overlay. Controls hide while playing when the pointer and keyboard focus are idle. Escape exits fullscreen and restores the windowed layout.

### Subtitles and audio

Audio tracks are read from the media file. Track rows place the full language name first (Japanese, English, Polish, etc.), followed by the track title, with codec, channels, and default status below. The same language-first labeling is used for subtitles. Text subtitle streams (including SRT, ASS/SSA, WebVTT, and MOV text) are converted to WebVTT. Users can also load external SRT/VTT/ASS/SSA files. Subtitle timing is adjusted relative to the original file timeline after seeks; subtitle delay can be changed in the panel, and one global subtitle style sets size (50–200%), font, background box, bold/italic and an outline or shadow. A loaded subtitle file is copied next to the video on the desktop (never overwriting; the server keeps its own copy of an upload) and same-named SRT/VTT/ASS/SSA files beside a video are offered as tracks. Android adds subtitle files from a title page or the player; a file picked on a title page without a connection, for a saved title, is queued and uploaded later.

Embedded bitmap tracks (PGS, DVD/VobSub, DVB, XSUB) use FFmpeg's bitmap-to-video overlay path, composited into the selected playback stream. Selecting a bitmap, turning it off, switching back to text, or changing bitmap delay reloads playback at the current position while preserving play/pause intent. Bitmap size/styling is preserved and its text-size controls are disabled. External bitmap sidecar files are not supported yet. PGS and DVD rendering, clearing, seeking into active captions, and positive/negative delay are covered by generated media tests; a DVD bitmap clip from the local Akira file was also decoded during development. ASS text survives conversion, but advanced styling and animation do not. Audio plays as stereo AAC unless the source track has 5.1 and the client reports a 6-channel output, in which case 5.1 AAC is kept. HDR (PQ/HLG) files direct play only when the client reports an HDR display and can decode the file as-is (HEVC `hvc1` Main 10 MP4 or VP9 profile 2 WebM); otherwise the transcode tone-maps to SDR BT.709. Android and offline downloads stay stereo/SDR. The server also reports `mkvDirect` in a title's info when a single-video-stream MKV's SDR non-Dolby-Vision video (8-bit H.264, HEVC or VP9 up to 2160p, or 10-bit HEVC up to 1080p) and first audio track (AAC, MP3, Opus, Vorbis or FLAC) are ones Android decodes; the Android app, which opts in with its Play MKV directly switch (on by default), then plays the original file from `/direct` instead of a transcode. Browsers and the desktop never act on it. The app falls back to the transcode at the same position if the player fails, and a chosen quality tier, audio delay, image subtitle or non-first audio track also uses the transcode. Saved offline copies of an MKV are unchanged. Track language choices, subtitle delay and size carry between episodes of a show and survive restarts; a title with no saved choice starts with its default audio track and subtitles off.

### Theme and zoom

The browser UI's footer (the ? button) and Android's account sheet have a Theme row: System follows the OS, or pick Light or Dark; the choice is kept per device. Android also has a Motion row (System, On, Off). The footer and Android's About sheet show the Matro version. The light theme is warm paper with the same single motion curve, and the player stays dark over the picture. Ctrl + / Ctrl = zoom in, Ctrl - zoom out, Ctrl 0 reset.

### Keyboard

| Shortcut | Action |
| --- | --- |
| Space | Play / pause |
| Left / right | Seek 10 seconds (on the landing reel: previous / next title) |
| Up / down | Adjust volume by 5% (0–150%) |
| M | Mute / unmute |
| F | Toggle fullscreen |
| Escape | Exit fullscreen, otherwise close details/tracks or return to library |
| Ctrl/Cmd + O | Open media files |
| Ctrl/Cmd + K | Open Search |

## Architecture

```text
packages/core/              Application services and host runtimes
  desktop/                 Local library, IPC runtime, scans, metadata, downloads, SSH
  server/                  HTTP/API, authentication, SQLite library and account state
  playback/                Shared encoder selection, preparation cache and range delivery
  client/                  Portable typed native API, playback URLs and text subtitle parsing
packages/browser-ui/        Shared browser UI, styles and assets
apps/desktop/               Electron entry, isolated preload and desktop HTML
apps/web/                   Vite entry, HTTP adapter, auth and profile UI
apps/mobile/                Expo React Native UI and native video surface
apps/server/                Server commands, Docker configuration and integration tests
tests/                      Core, real media, cache and Electron/web UI tests
design/                     Original design references
```

The renderer has no Node.js integration and runs sandboxed with context isolation. Only packaged UI files are served through `matro://app`. New windows, navigation, and permission requests are denied. Main-process IPC checks its sender and frame. Playback and embedded subtitle requests reference catalog IDs instead of arbitrary renderer-provided input paths. The stream service binds only to `127.0.0.1` and uses random session tokens. FFmpeg subprocesses use argument arrays, not shell command interpolation. Media decoding is limited to local-file protocols; arbitrary renderer-provided server URLs are not accepted as playback inputs; configured SSH sources use the authenticated media gateway.

Library state lives in `library.json` in Electron's user-data directory and is written through a temporary file and rename. Media files are left in place. No telemetry, accounts, or external font requests are included. Network features are optional: configured SSH media access, TMDB metadata, and explicit movie browsing with qBittorrent download management. Optional movie browsing and qBittorrent download management use `packages/core/desktop/torrents.cjs`, with separate OS-encrypted settings in `downloads.json`; see [download documentation](docs/downloads.md). Online subtitle search is a third optional network feature: it uses the key shipped with Matro, which `MATRO_OPENSUBTITLES_KEY` can replace on a server, and is off while there is none. It runs only when someone searches. The server or desktop main process makes every request and sends a hash of the video, its IMDb or TMDB id or its cleaned title and year, never a file or folder name. The key and the owner's optional OpenSubtitles.com login are stored on that side only (OS-encrypted on desktop, owner-readable files on a server), are sent only to OpenSubtitles hosts and never return to a client. The login is used only for the head account's own searches and downloads. On a server a chosen result is kept for the account that asked and shown to nobody else; uploaded files stay shared. Another optional network service is TMDB metadata (`packages/core/desktop/metadata.cjs`): it runs only when TMDB credentials are configured in a local `.env` or the environment, lives entirely in the main process, sends cleaned title names, and serves downloaded artwork to the renderer through `matro://app/artwork/` so the renderer's content security policy stays `'self'`-only. Local files win over TMDB, which stays optional: `poster.jpg`/`folder.jpg`, `fanart.jpg`, `<name>-poster.jpg`/`<name>-fanart.jpg` (JPEG) and a `.nfo` (`movie.nfo`, `tvshow.nfo` or `<name>.nfo`: title, year, plot, tmdb id) beside the title give artwork and details on desktop and server with no credentials. A tmdb id in an NFO pins the TMDB match. Generic names apply only when a folder holds one title.

## Tradeoffs and known gaps

The FFmpeg bridge makes broad decoding practical without a native addon or an independently installed player. It is a compatibility-first first implementation, not a final VLC-equivalent playback engine. Direct play and remuxing avoid unnecessary video encoding; hardware encoding/decoding is attempted when usable, with a bounded software fallback. The disk cache renders ahead independently of the player. Transcoding still introduces startup/seek latency; it does not preserve HDR, original bitstream audio, multichannel output, or every codec feature. Fast seeks depend on the source's index and keyframes. Protected media is outside scope.

Before positioning Matro as a high-end 4K desktop player, evaluate an embedded libmpv/libVLC engine or another maintained native render integration. Priorities are direct decode, hardware acceleration, color management/HDR, surround/passthrough, richer subtitle rendering, and reliable audio/subtitle preference matching. The UI/IPC boundary is deliberately separate from the current streaming backend to make that replacement possible.

Other gaps: scan cancel, a database for very large collections, duplicate-show disambiguation, accessibility review beyond implemented labels/focus states, code signing, and automated update delivery. Windows is the verified initial target; macOS/Linux installers and platform behavior need their own validation.

## Roadmap

1. **Desktop foundation (current):** real local playback, design-based library/player, queue, resume, language-first tracks, text/bitmap subtitles, hover previews, fullscreen playback, and packaging configuration.
2. **Desktop quality:** validate against a real-world codec corpus; improve native decode/performance, subtitle fidelity, fullscreen behavior, artwork, file associations, accessibility, and release packaging.
3. **Server contract (implemented):** authenticated catalog, direct-play ranges, shared preparation, subtitles, per-account watch state and native bearer sessions.
4. **Desktop receiver:** the Server button beside Matro opens Playback source and remembers the chosen server across launches. It is available in local mode, receiver mode and before sign-in, for changing servers or returning to This PC. Unavailable servers open settings and a reconnect screen. Receiver mode uses Matro's floating controls without native title/menu bars, and Electron manages fullscreen. `npm run start:receiver -- https://matro.example.com` (or `MATRO_SERVER_URL`) also opens the authenticated server UI in an isolated Electron window. Media preparation runs on the server. Local mode keeps local/mounted folders and SSH playback.
5. **Web and mobile (implemented):** Vite imports the shared browser UI; Expo uses native screens and expo-video. Android also has library folder administration, series release browsing and subtitle uploads.

The self-hosted service lives in [apps/server](apps/server/README.md), browser UI in [apps/web](apps/web), and native app in [apps/mobile](apps/mobile/README.md). Desktop local state remains separate from server account state; receiver mode uses server account state.

## Running, testing, and releases

Use the commands in `README.md`. Unit/integration tests generate short real files, exercise filename parsing/scans, inspect actual audio/subtitle streams, and decode the loopback output. Electron tests exercise the empty library, imports through the application boundary, playback, seeks, queue, tracks, and progress persistence in an isolated profile.

The pack command creates a local unpacked app. The dist command creates an unsigned Windows development installer. Public releases still need exact binary/license/source compliance checks (especially GPL-enabled FFmpeg builds), signing, an icon, platform testing, and an update strategy. See `THIRD_PARTY_NOTICES.md`.
