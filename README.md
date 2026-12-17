# Margin

Read-only review app for macOS: browse a file tree, preview any file type, and see what changed.
Built with Tauri 2, React and TypeScript. See `CLAUDE.md` for how it works and `docs/PLAN.md` for status.

    task dev     # run with hot reload
    task check   # lint + tests

## Install

Download the latest `.dmg` from [Releases](https://github.com/jpoirier-nfit/margin/releases), open it and
drag Margin to Applications. Builds are universal (Apple silicon and Intel).

Builds are signed ad hoc, not with an Apple Developer ID, so macOS blocks the first launch of a browser
download. Do either of these once:

- Right-click Margin in Applications, choose Open, then Open again; or
- `xattr -dr com.apple.quarantine /Applications/Margin.app`

Downloading with `gh release download -R jpoirier-nfit/margin -p '*.dmg'` avoids the block.

## Releasing

Set the same version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, merge,
then push a tag: `git tag v0.1.0 && git push origin v0.1.0`. The `release` workflow builds the app and
creates a draft Release; publish it from GitHub when it looks right.
