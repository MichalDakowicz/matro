# Matro — agent notes

## Commits, pull requests and releases

- Do not credit Claude or any AI tool in commits, pull requests or release notes.
- No `Co-Authored-By:` trailers in commit messages.
- No "Generated with Claude Code" (or similar) lines in PR descriptions or release notes.
- A merge that raises the version in the root `package.json` makes a release, other merges do not. Raise it only there, with notes in `docs/releases/<version>.md`. After the merge CI makes the draft with the Windows installer; once the server runs that version, `npm run release:android` in the main checkout adds the signed APK and publishes. See `docs/releasing.md`.
- The Android signing key and its password never go to GitHub, into a log or into an argument. A published release is never changed.

## Testing

- Run `npm run build:web` before `npm run test:server` on a fresh checkout. Locally, run lint-level checks and only the tests near the change (`npm test`, `npm run test:server`, `npm run test:mobile`, `npm run typecheck:mobile`, or one spec with `npx playwright test <name>`). CI runs the full suites, end to end included.
- Run the core and Playwright suites separately in each worktree. Both regenerate the same media fixtures.
- Verify desktop and web flows with the existing Playwright fixtures. Use `npm start` for manual desktop checks or `npm run dev:web` with the project server for manual web checks. Use an isolated profile, server data directory, and mock download providers for automated tests. Keep any running user instances in place.
- Check changed screens in both themes, at desktop and narrow web widths, and through their keyboard paths. Exercise reload and failure states for any changed network or watch-progress flow. Report what was verified on native separately from desktop and web.
- CI runs these checks on every PR, and nothing merges on red.
