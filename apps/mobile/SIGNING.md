# Android release signing

Releases up to 0.9.1 were signed with the React Native template `debug.keystore`
(SHA-256 `fac61745…033b9c`, `CN=Android Debug`). That key is public: anyone could sign an
APK that Android installs as an update over Matro and inherits its saved server session.
Phone scanners also flag it as "Signed with Android Debug Certificate".

From the next release on, APKs carry a key rotation (APK Signature Scheme v3):

| Signer | Key | Used by |
| --- | --- | --- |
| v2 block | old debug key | Android 7–8 (minSdk is 24) |
| v3 block | Matro release key + lineage | Android 9+ |

The lineage proves the release key replaces the debug key, so installed apps update in
place, with no uninstall and no data loss. The debug key has no rollback capability in the
lineage. Once a phone on Android 9+ has installed a rotated APK, it refuses updates
signed with the debug key alone.

## Files

Everything lives in `credentials/` at the repo root (gitignored, never commit it):

| File | What |
| --- | --- |
| `matro-release.jks` | release key, PKCS12, alias `matro`, RSA 4096 |
| `matro-release.properties` | `password=` for the store and the key |
| `matro.lineage` | rotation record debug key → release key |
| `old-debug.keystore` | the template debug key (password `android`, alias `androiddebugkey`) |

Release key SHA-256: `a47ca0b1394cf87c7d3f3446576d5fa3e3da8deb66f7bfe0b229e9cab627130b`.

**Back up `matro-release.jks`, its password and `matro.lineage` outside this PC.** Losing the
release key means no future APK can update over installed copies. Users would have to
uninstall and lose offline downloads.

## Signing a release

The home server does it, see [docs/releasing.md](../../docs/releasing.md). `scripts/release.sh` leaves an APK without any
signature, and a step of its own, which gets the key and none of Matro's code, signs it with both keys like this:

```sh
java -jar <build tools 37.0.0>/lib/apksigner.jar sign \
  --ks credentials/old-debug.keystore --ks-pass file:<file with its password> --ks-key-alias androiddebugkey \
  --next-signer --ks credentials/matro-release.jks --ks-pass file:<file with its password> --ks-key-alias matro \
  --lineage credentials/matro.lineage --rotation-min-sdk-version 28 \
  --out Matro-<version>-android.apk app-release-unsigned.apk
```

Each key has a password file of its own, also when the passwords are the same: apksigner reads a shared one line by line.
A password never goes in as an argument: other programs can read arguments. Before the server publishes, it compares the
signers and the lineage with the last published APK, so any other signature stops there.

The verify output must show `v2 ... true`, `v3 ... true` and
`V3.0 Signer: certificate DN: CN=Matro`. Gradle has aligned the APK already; `zipalign` after
`apksigner` would break the signature.

Always sign with this exact command. An APK signed with the debug key alone will not
install over a rotated one on Android 9+. An APK signed with the release key alone, with
no lineage, will not install over 0.9.1 or older.

## Recreating the lineage

Only if `matro.lineage` is lost but both keys still exist:

```sh
java -jar <build tools 37.0.0>/lib/apksigner.jar rotate --out credentials/matro.lineage \
  --old-signer --ks credentials/old-debug.keystore --ks-pass pass:android --ks-key-alias androiddebugkey \
  --new-signer --ks credentials/matro-release.jks --ks-pass stdin --ks-key-alias matro
```

`apksigner.jar lineage --in credentials/matro.lineage --print-certs` should list the debug key first
with `Has rollback capability: false`.
