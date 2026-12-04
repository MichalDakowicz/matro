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

Build as before (see README). Gradle still signs `app-release.apk` with the debug key from
the generated `android/`. Then re-sign it with both keys:

```sh
export JAVA_HOME="C:/Program Files/Java/jdk-20"
BT=/c/Android/sdk/build-tools/37.0.0
C=credentials
PW=$(sed -n 's/^password=//p' $C/matro-release.properties)
"$BT/apksigner.bat" sign \
  --ks $C/old-debug.keystore --ks-pass pass:android --ks-key-alias androiddebugkey \
  --next-signer --ks $C/matro-release.jks --ks-pass "pass:$PW" --ks-key-alias matro \
  --lineage $C/matro.lineage --rotation-min-sdk-version 28 \
  --out Matro-<version>-android.apk app-release.apk
"$BT/apksigner.bat" verify -v --print-certs Matro-<version>-android.apk
```

The verify output must show `v2 ... true`, `v3 ... true` and
`V3.0 Signer: certificate DN: CN=Matro`. If `zipalign` ever runs, run it before `apksigner`,
never after.

Always sign with this exact command. An APK signed with the debug key alone will not
install over a rotated one on Android 9+. An APK signed with the release key alone, with
no lineage, will not install over 0.9.1 or older.

## Recreating the lineage

Only if `matro.lineage` is lost but both keys still exist:

```sh
"$BT/apksigner.bat" rotate --out $C/matro.lineage \
  --old-signer --ks $C/old-debug.keystore --ks-pass pass:android --ks-key-alias androiddebugkey \
  --new-signer --ks $C/matro-release.jks --ks-pass "pass:$PW" --ks-key-alias matro
```

`apksigner lineage --in $C/matro.lineage --print-certs` should list the debug key first
with `Has rollback capability: false`.
