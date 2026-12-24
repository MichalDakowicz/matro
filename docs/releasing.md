# Releasing the apps

A merge that raises the version makes a release. Every other merge releases nothing, and nobody releases by hand.

The version is in the root `package.json` and nowhere else. The mobile app, the settings pages and the server read it from there, and Android's `versionCode` is computed from it (`apps/mobile/version-code.cjs`).

1. **In the PR:** `npm version 0.11.0 --no-git-tag-version`, and write `docs/releases/0.11.0.md`, the notes people see. Without that file the tests fail.
2. **CI, after the merge:** it tests `main`, builds the Windows installer on a GitHub machine and puts it on a draft release `v0.11.0`, when that version is above the last published one (`scripts/release.cjs`). Until it is published, the draft follows the newest green `main` with that version.
3. **The home server,** once that CI run is green: it builds the APK from the same commit with `scripts/release.sh`, signs it, checks it against the last published APK, adds it with `SHA256SUMS.txt` to the draft and publishes. From then on the update check finds it. Where Matro's own server is deployed the same way, that goes first: a newer server works with older apps, the other way round features are missing.

**Before the first release,** switch on "Release immutability" in the repository settings on GitHub. Without it, a late CI run could still change a release that was published a second earlier.

## What the server relies on

- **The proof in the draft.** Its text ends with a line that nobody sees on the page, and that the server takes out: `<!-- cd <commit> <sha256> <file> -->`. It names the full commit the installer was built from, its checksum and its name. Without it, or with one of another commit, nothing is published.
- **The jobs `installer` and `draft` run on every push to `main`** and skip only their steps when there is nothing to release. The server takes a skipped job for one that was not green.
- **`scripts/release.sh`** runs after `npm ci`, needs JDK 17, the Android SDK and `apps/mobile/google-services.json`, which is not in the repository; without it phones would get no push alerts, so it stops. It leaves `apps/mobile/android/app/build/outputs/apk/release/app-release-unsigned.apk` for ARM64 and x86-64. It never sees a key.

The signing key and its password are only in the server's signing step and in `credentials/` on the PC. They never go to GitHub, not as secrets either. How it signs: [SIGNING.md](../apps/mobile/SIGNING.md).

## When it stops

Nothing is public until the last step.

- **A failed CI job:** run it again. It repairs the same draft, and an old run never takes a newer draft back.
- **`installer` or `draft` failed:** `main` is red, so the server deploy waits too. Running the job again fixes both.
- **More than 5 days later:** run all jobs again, not only `draft`. The installer that `draft` picks up is kept for 5 days.
- **The server waits for the installer:** the draft has none for this commit. Look at the job `draft` of the newest run on `main`.
- **Something wrong in a published release:** it is never changed. Fix it, raise the version and release again. Android installs no lower version over a higher one.
