# Matro native mobile

The Expo SDK 57 application renders the responsive web design with React Native screens and expo-video (Android ExoPlayer / iOS AVPlayer). There is no WebView. The floating icon dock, tilted poster reel, continue cards, three-column shelves, title heroes and player overlays follow the web composition. See [the native design mapping](../../docs/native-design.md). The server still owns media and performs compatibility preparation when the device needs it.

From the repository root:

```sh
npm install
npm run start:mobile
npm run android --workspace @matro/mobile
npm run ios --workspace @matro/mobile
npm run typecheck:mobile
npm test --workspace @matro/mobile
```

Android builds require Android Studio's SDK and a supported JDK; iOS builds require macOS and Xcode. `expo run:android` / `expo run:ios` generate their native projects. Generated platform folders are ignored; app identity is preserved to allow existing installations to update.

The server address is stored with AsyncStorage. Sessions are stored with Expo SecureStore and sent as bearer headers to the API, artwork and native player. Login still uses the same accounts and invitations; logout and server-side password resets revoke sessions. An existing valid WebView cookie is exchanged for a native session through the authenticated, CSRF-protected session endpoint.

On a phone, "Scan code" on the server screen reads a QR code holding the plain server URL, optionally with an invite: `https://matro.example.com?invite=ABCD-EFGH-JKMN`. Only http and https links are accepted; the address then connects exactly as if typed, and an invite opens the join form already filled in. No client shows such a code yet. The camera permission is asked for on that tap only, and the button is hidden on Android TV.

Library shelves and grids are virtualized. Only four font files are bundled. Video buffers ahead natively, while the server prepares the movie on disk. Recovery retries twice from the current position, then shows an explicit retry action. Progress saves about once a second while playing, on pause and seek, and when backgrounding/leaving. Autoplay follows the queue: a show's next queued episode first, then the next unwatched queued title. Text VTT subtitles render as native text; bitmap subtitles are composited by the host. Basic text cues are supported; advanced ASS styling is not. Rotation preserves the player instance, fullscreen hides Android's status and gesture bars, and exiting restores the entry orientation even with system rotation locked.

A temporary disk download continues to the end independently of the native buffer. Completing it leaves the active decoder running; the next seek or retry can use the local copy. Source replacements run in order, preserve the latest pause choice, and ignore obsolete seek clocks so progress and subtitles stay on the requested timeline.

Plain HTTP is enabled for Android LAN servers; use HTTPS for remote access. iOS retains platform transport restrictions, so use an HTTPS server there. Native screens provide movie/series release search, host download management and administrator folder browsing/add/remove/rescan. Subtitle files can be added from a title page or the player.

Mnemo (only when the server has it on): Account links this Matro account to Mnemo with a code approved in Mnemo. Title pages gain IMDb and TMDB buttons, a Mnemo button for linked accounts, and "Your rating" with Mnemo's scales (overall 0–5 in 0.1 steps, Story / Acting / Ending / Enjoyment in half points, per season for shows); ratings work unlinked. `matro://title/movie/603` and `matro://title/tv/1399/s2` open that title from Mnemo, on a cold start or signed out too (the link waits for sign-in). What to watch opens from a pill beside the Library chips: a full page of three stacked reels that roll through your posters and land on the picks, with suggestions not in your library rising from the bottom. On Android TV rating editing is hidden and only your score shows.

Bundle validation without Android SDK:

```sh
npm exec --workspace @matro/mobile -- expo export --platform android --output-dir ../../.test-media/mobile-export
```

This creates native JavaScript/Hermes assets, not an installable APK. A release build and device playback check are required before distribution.

The 0.7.6 native release APK (version code 7) was built and installed in place on the connected ARM64 phone, preserving its matching app signature and data; the existing signed-in library loaded after launch. On this Windows setup the SDK is at `C:\Android\sdk`; set `ANDROID_HOME` and `JAVA_HOME` before building. If the global Gradle properties reference a missing Android Studio JBR, override it with `-Dorg.gradle.java.home=<your JDK>` when invoking Gradle. The validated local build used JDK 20 and `:app:assembleRelease -PreactNativeArchitectures=arm64-v8a`. The standalone APK is under `android/app/build/outputs/apk/release/app-release.apk` and contains its JavaScript/Hermes bundle. That is for device tests. Releases come from `npm run release:android`, see [docs/releasing.md](../../docs/releasing.md): it builds from a clean checkout and signs as described in [SIGNING.md](SIGNING.md).
