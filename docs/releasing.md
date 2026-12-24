# Releasing the apps

A merge that raises the version makes a release. Every other merge releases nothing.

The version is in the root `package.json` and nowhere else. The mobile app, the settings pages and the server read it from there, and Android's `versionCode` is computed from it (`apps/mobile/version-code.cjs`).

1. **In the PR:** `npm version 0.11.0 --no-git-tag-version`, and write `docs/releases/0.11.0.md`, the notes people see. Without that file the tests fail.
2. **After the merge** CI tests `main`, builds the Windows installer on a GitHub machine and puts it on a draft release `v0.11.0`, when that version is above the last published one. Until it is published, the draft follows the newest green `main` with that version, and its notes come from the file each time.
3. **The server first:** it must run the new version before the apps go out. A newer server works with older apps, the other way round features are missing.
4. **On the PC with the signing key:**

   ```sh
   npm run release:android
   ```

   It builds the APK from exactly the draft's commit, signs it, checks the signature and the version, adds it with `SHA256SUMS.txt` to the draft and publishes. From then on the update check finds it.

`npm run release:android -- --dry-run` does the same for the commit of this checkout and stops with the signed APK in `dist/android/`, before anything goes to GitHub.

## What it needs

- `credentials/` (see [SIGNING.md](../apps/mobile/SIGNING.md)) and `apps/mobile/google-services.json` in the main checkout. Both are ignored by git. Without the second one phones would get no push alerts, so the command stops.
- The Android SDK with build tools 37.0.0 and a JDK, 17 to 24: `ANDROID_HOME` and `JAVA_HOME`, or `C:/Android/sdk` and `C:/Program Files/Java/jdk-20`.
- `gh`, signed in with write access.
- About 10 GB free for the build folder `mr-<commit>` in the root of the drive, which is removed afterwards.
- About 12 GB of free memory. With less, Windows stops the build or other programs: close emulators first.

## When it stops

Nothing is public until the last step, so run it again. An APK that is already built from the same commit is used again.

- **The draft moved**, or CI is still running on `main`: another merge came in. Wait for CI, then run it again; it builds the new commit.
- **No complete Windows installer:** run the failed job of that CI run again. It repairs the same draft.
- **Something wrong in a published release:** it is never changed. Fix it, raise the version and release again. Android installs no lower version over a higher one.

## The three steps

They can run on their own, so another machine can take one over. The folder is what they hand on.

| Step | Does | May read |
| --- | --- | --- |
| `node scripts/release-android.cjs build <commit> <folder>` | clean copy of the commit, `npm ci`, `expo prebuild`, Gradle | the repository and `google-services.json`; no tokens or paths to the key are passed on |
| `node scripts/release-android.cjs sign <folder>` | align, sign, check | `credentials/`, no other step does |
| `node scripts/release-android.cjs publish <folder>` | check, upload, publish | the signed APK and `gh` |

The signing key and its password never go to GitHub, not as secrets either.
