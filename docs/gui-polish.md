# GUI Transition and Visual Refinements

## Overview

This update improves transitions across the desktop workspace sidebar, memo list, and editor. It keeps EdgeEver’s existing charcoal palette, brand green, dark theme, and extension-theme support while making navigation feel more continuous and the workspace easier to scan.

## Sidebar and notebook tree

- Anchored the collapsed icon rail to a fixed `3.5rem` track so its icons do not drift as the sidebar width animates.
- Added staggered fades and subtle translations for the expanded panel, icon rail, and footer to reduce abrupt changes during collapse and expansion.
- Added CSS Grid height transitions for both expanding and collapsing notebook branches. Hidden branches also use `inert` and `aria-hidden`.
- Wrapped notebook tree items with `React.memo` to reduce repeated rendering when the selected notebook changes.
- Skipped unnecessary auto-scroll after a direct notebook click. External navigation still scrolls smoothly when the destination is outside the visible area.
- Added a desktop EdgeEver brand header, sync status dot, compact rail logo, navigation separators, and clearer notebook section hierarchy.
- Refined the navigation tray, create action, profile button, and count badges with more deliberate borders, shadows, hover states, and press feedback.

## Memo list and editor

- Added a subtle title transition when switching notebooks, tags, or the trash view.
- Added a desktop shortcut for switching between preview and compact list density.
- The idle search field now shows the actual default shortcut: `⌘F` on macOS and `Ctrl+F` on Windows.
- Replaced plain loading text with lightweight skeletons. The empty memo list and unselected editor now use workspace cards with the brand mark and action hints.
- Added a lightweight animation to the selected memo indicator and refined tag chips with subtle borders.
- Resizer handles show a centered brand-colored grip only on hover or keyboard focus.

## Consistent surface styling

- Unified dropdown, context, select, and dialog surfaces with softer corners, borders, and layered shadows.
- Added layout containment to the sidebar, memo list, and editor to limit layout effects between adjacent panes.
- Added dark-theme styling for the new surfaces while preserving extension-theme overrides.
- Preserved the existing workspace palette and brand color values.

## Verification

- `bun run typecheck`: passed.
- `bun run typecheck:mobile`: passed.
- `bun run build:web`: passed.
- Related UI, sidebar, palette, dark-theme, and system-information tests: 62 passed, 0 failed.
- The offline notebook-creation case in `WorkspaceApp.create-memo.test.mjs` remains failing: its regex expects a literal `networkMode`, while the query uses `getDesktopQueryNetworkMode()`. The same failure occurs in an existing workspace baseline copy and is unrelated to these GUI changes.

## Windows build and overwrite installation

- `bun run build:desktop:offline`: passed, producing `release/desktop-offline/EdgeEver-Offline-2.35.0-windows-x64.exe`.
- Offline build and Windows CI configuration tests: 20 passed.
- Installer SHA-256: `0AB0C4ED8DA35BC091816EFD5477604D0DFEADFC5B916403D7366C0B2144B21D`.
- Backed up the old application and installed over `%LOCALAPPDATA%\Programs\edgeever-offline`. The installer exited with code `0`, preserving existing user data.
- Hashes of 5 key installed application files and all 1,272 Web files match the build output. The Web entry differs from the old package, confirming that the interface resources were updated.
- Ran `scripts/verify-desktop-offline.mjs` with Node against the installed application: 9 checks passed, covering automatic local authentication, renderer external HTTPS blocking, note and attachment creation, editor persistence, full native restart persistence, and shutdown cleanup. Tests used an isolated profile without adding test data to the real notebook database.
- Started with the normal user profile: the main window responds, the backend and sidecar are running, and `/api/health` returns `ok: true` with migration `0109`.

## Verification limits

- This was a local same-version overwrite update of `2.35.0`; automatic updates and cross-version data migration were not verified.
- The Windows installer is not Authenticode-signed.
- Manual visual acceptance has not been performed. Animation quality and layouts at different window sizes still require hands-on confirmation.
