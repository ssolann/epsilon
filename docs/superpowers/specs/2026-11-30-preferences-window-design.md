# Preferences window, Cluely-parity shortcuts, and Ask thread

Date: 2026-11-30. Status: proposed, not yet implemented.

Reference: three Cluely 2.1.30 screenshots (General page, Keyboard Shortcuts page, Ask chat). Epsilon copies the layout, hierarchy and interaction model. It does not copy copy, branding, or features Epsilon does not have (cloud account, billing, calendar).

## Goal

1. A real macOS-style Preferences window (sidebar + content pane) replacing the 240 px hover popover and the separate 353 px shortcut editor.
2. The Keyboard Shortcuts page lists Cluely's 11 shortcuts, same order, same labels (Epsilon for Cluely), same default keys, same per-row interaction (click to rebind, Esc cancel, Delete clear, reset arrow).
3. The Ask window becomes a chat thread with the input on top, a bottom toolbar, and a New Chat action on Cmd+R.
4. One shared visual language (tokens) so header, Ask, palette and Preferences look like one app.

## Open decisions (answer before Phase 1)

| # | Question | Recommendation |
|---|---|---|
| D1 | "Upon loading": open Preferences on every launch, or only on first run? | **Decided 2026-11-30: first run only** (no provider configured), replacing the ApiKeyHeader onboarding. Later launches open it on Cmd+, or gear click. |
| D2 | Epsilon has 6 shortcuts Cluely lacks (palette, auto-hide, click-through, screenshot, prev/next response). Keep them? | **Keep, in a second "Epsilon" group under the 11 Cluely rows.** They stay registered and in the palette. Dropping them is a deletion in `actions.js` later if wanted. |
| D3 | Sidebar items. Cluely: General, Calendar, Modes, Keyboard Shortcuts, Security, Billing, About. | **General, Models, Modes, Keyboard Shortcuts, Privacy, About.** Calendar and Billing have no Epsilon backing and the repo rule is never to reintroduce cloud. "Modes" = presets (same idea as Cluely's Modes). "Privacy" = Cluely's Security slot. |

## Shortcut diff (macOS defaults)

| Cluely row (order kept) | Cluely key | Epsilon action id | Today | Change |
|---|---|---|---|---|
| Toggle visibility of Epsilon | ⌘ \ | `toggleVisibility` | ⌘ \ | none |
| Ask Epsilon about your screen or audio | ⌘ ↵ | `nextStep` | ⌘ ↵ | relabel |
| Start a new chat | ⌘ R | `newChat` | — | **new action** |
| Open Epsilon settings | ⌘ , | `toggleSettings` | ⌘ , | opens Preferences window instead of popover |
| Start or stop an Epsilon session | ⇧ ⌘ \ | `toggleListen` | ⌘ L | **default changes**, needs migration |
| Move the window position up | ⌘ ↑ | `moveUp` | ⌘ ↑ | relabel |
| Move the window position down | ⌘ ↓ | `moveDown` | ⌘ ↓ | relabel |
| Move the window position left | ⌘ ← | `moveLeft` | ⌘ ← | relabel |
| Move the window position right | ⌘ → | `moveRight` | ⌘ → | relabel |
| Scroll the response window up | ⇧ ⌘ ↑ | `scrollUp` | ⇧ ⌘ ↑ | relabel |
| Scroll the response window down | ⇧ ⌘ ↓ | `scrollDown` | ⇧ ⌘ ↓ | relabel |

Epsilon-only group (unchanged keys): `togglePalette` ⌘K, `manualScreenshot` ⇧⌘S, `previousResponse` ⌘[, `nextResponse` ⌘], `toggleAutoHide` ⇧⌘H, `toggleClickThrough` ⌘M. Hardcoded, not in the table: ⇧⌘1…n monitor switch, ⇧⌘←/→ edge snap. These stay hardcoded and are not shown (Cluely does not show them either).

Windows/Linux defaults: same with Ctrl. `Ctrl+R` is not in `commonSystemShortcuts`; fine.

**Known conflict (found 2026-11-30):** while Cluely is running it captures ⌘R and ⇧⌘\ before Epsilon sees them (⌘R is swallowed, ⇧⌘\ arrived as ⌘\). With Cluely quit, both deliver correctly to Epsilon and to a bare Electron probe. Running both apps at once is unsupported; the Keyboard Shortcuts page should say so in its conflict feedback when the OS refuses a registration.

Migration: `loadKeybinds()` only fills *missing* ids. Add a one-time rule: if the saved accelerator for `toggleListen` equals the *old* default (`Cmd+L` / `Ctrl+L`), rewrite it to the new default. Pure function `migrateKeybinds(saved, platform)` in `actions.js`, tested.

## Architecture

### Window: `preferences` (new), replaces `settings` popover + `shortcut-settings`

`windowManager.createFeatureWindows` gains a `preferences` case. Unlike the other children it is a normal window:

```js
new BrowserWindow({
  width: 980, height: 720, minWidth: 820, minHeight: 560,
  show: false, frame: false, titleBarStyle: 'hiddenInset',
  trafficLightPosition: { x: 20, y: 20 },
  transparent: false, backgroundColor: '#1c1c1e',
  vibrancy: process.platform === 'darwin' ? 'under-window' : undefined,
  resizable: true, alwaysOnTop: false, parent: undefined,
  webPreferences: { ...commonChildOptions.webPreferences },
})
```

Loads `content.html?view=preferences`. Content protection follows the global flag like every other window. Visibility still goes through `window:requestVisibility` so the screen-share watcher and toggle-all keep working; `preferences` is excluded from `lastVisibleWindows` restore the same way `settings` is today. Hidden on close (the red light hides, does not destroy). Centered on the display that holds the header the first time, then remembers bounds in the settings store (`preferencesBounds`).

`settings` and `shortcut-settings` windows, their layout-manager positioners, `settingsHideTimer`, and the header's `mouseenter`/`mouseleave` show/hide are deleted. The gear button becomes a click that opens `preferences`. `toggleSettings` toggles `preferences`.

### Renderer: `src/ui/preferences/`

Lit, same build as the rest (`build.js` bundles `content.js`).

- `PreferencesView.js` — shell: sidebar (search, account card, nav list), content pane with back/forward history (an in-memory stack of page ids), routes `?page=` for deep links (`shortcut:open` lands on `keyboard`).
- `pages/GeneralPage.js` — hero (icon tile, title, blurb) + **Software Update** card (version, Check for updates → existing auto-update flag + `autoUpdater.checkForUpdates()`), **Preferences** card: Invisibility (content protection toggle, existing), Open at login (`app.setLoginItemSettings`, new IPC), Auto-hide on screen share (existing), Automatic updates (existing).
- `pages/ModelsPage.js` — API keys per provider, LLM/STT model pickers, Ollama/Whisper install progress. This is a move of the current `SettingsView` sections into card layout, not a rewrite of the logic.
- `pages/ModesPage.js` — presets list/edit/delete (current preset section).
- `pages/KeyboardPage.js` — Cluely table: Name column, Hotkey column, per-row reset arrow. Click the hotkey → capturing state; keydown parses via the existing `_parseAccelerator`; Esc cancels; Delete/Backspace clears; reset arrow restores that row's platform default (dimmed when already default). **Autosave per row** (no Save/Cancel bar); conflicts shown inline under the row. Rows come from a pure `shortcutRows(keybinds, platform)` that returns `[{group, id, label, accelerator, isDefault}]` in Cluely order then Epsilon group.
- `pages/PrivacyPage.js` — content protection, auto-hide, redaction policy summary (from `privacy/policy.js`), "all data is local" explainer, data folder reveal.
- `pages/AboutPage.js` — name, version, license, repo link, Quit.
- `components/`: `pref-card`, `pref-row` (icon tile + title + subtitle + trailing control), `pref-toggle`, `pref-hotkey`, `pref-nav-item`. Shared `shortcutGlyphs.js` (already planned for palette) renders ⌘ ⇧ ↵ ↑ etc. in key caps.

Every page talks to main through the existing `window.api.settingsView.*` surface plus three new calls: `getLoginItem/setLoginItem`, `checkForUpdates`, `shortcut:saveOne(id, accelerator)`.

### Shortcuts service

- `actions.js`: relabel per the table, add `newChat` (`Cmd+R` / `Ctrl+R`, `inPalette: true`), change `toggleListen` defaults, add `cluelyOrder`/`group` so the page and palette order match, add `migrateKeybinds`.
- `shortcutsService`: `newChat` handler calls `askService.startNewChat()`; `toggleSettings` targets `preferences`; `openShortcutSettingsWindow` becomes `openPreferences('keyboard')`; the global `unregisterAll()` while the editor is open is replaced by unregistering only while a row is capturing (`shortcut:captureStart/End` IPC) so the rest of the app keeps working with Preferences open.
- `saveOne(id, accelerator)` upserts one row and re-registers.

### Ask thread (Cluely chat screenshot)

- `askService`: a `thread` array `[{role, text, screenshotId?}]` for the current session; `sendQuestion` appends; `startNewChat()` clears it, creates a new ask session row, broadcasts `ask:stateUpdate`. Prev/next response navigation keeps working on the thread.
- `AskView` layout: top bar = back arrow (closes), "Ask follow-up" input, ↵ button. Body = scrollable thread: user bubble right-aligned with a "View screenshot" link when one was attached, assistant response left with the existing markdown streamer and per-response copy. Bottom toolbar = app mark, Screenshot (attach), Invisibility toggle, Modes (preset picker popover), Listen state, and "New Chat ⌘R" with live key caps from `shortcuts.newChat`.
- Window: fixed ask height grows to a max of 700 as now; thread scrolls inside. Scroll shortcuts target the thread.

### Design system

`src/ui/styles/tokens.css` imported by `header.html` and `content.html`; components read `var(--…)`. Cluely-derived values, Epsilon-owned names:

- Surfaces: window `#1c1c1e` at 0.94, card `rgba(255,255,255,.06)`, row divider `rgba(255,255,255,.08)`, sidebar active `rgba(255,255,255,.10)`.
- Radii: window 14, card 16, row control 8, key cap 6, icon tile 8.
- Type: `-apple-system`, 13/15/17/28 scale; secondary text `rgba(255,255,255,.55)`.
- Accent: `#0a84ff` toggles and primary buttons; icon tiles per section (gray, red, purple, gray, gray, green, blue like Cluely's palette).
- Motion: 160 ms ease-out on hover/press, 220 ms page crossfade, no spring.

Impeccable `init` writes `PRODUCT.md` and `DESIGN.md` from this section before Phase 3 so the tokens are the documented authority.

## Phases

Each phase ships on its own branch and merges green.

**Phase 1 — shortcuts parity (pure + service, ~half day)**
`actions.js` changes, `migrateKeybinds`, `newChat` action and `askService.startNewChat()`, palette picks up the new row automatically. Tests: table invariants extended, order matches the Cluely list, migration cases (old default → new, custom → untouched, missing → default).

**Phase 2 — Preferences window shell + Keyboard page (~1 day)**
New window, `PreferencesView`, sidebar, nav history, `KeyboardPage` with autosave and per-row reset. `toggleSettings`, gear click, and the old "Edit Shortcuts" entry all land here. Old `shortcut-settings` window deleted. Tests: `shortcutRows` grouping/order/isDefault.

**Phase 3 — tokens + General/Models/Modes/Privacy/About (~1.5 days)**
`tokens.css`, `pref-*` components, pages moved from `SettingsView`. First-run flow opens Preferences on the Models page when no provider is configured (D1). Old `settings` popover deleted, header gear restyled. Impeccable `init` + DESIGN.md here.

**Phase 4 — Ask thread (~1 day)**
`askService` thread model, `AskView` relayout, bottom toolbar, New Chat wired end to end.

**Phase 5 — polish pass**
Header and palette restyled on tokens; one Impeccable `detect` run over `src/ui`; manual check of Cmd+\ while Preferences is open, screen-share auto-hide, multi-display centering, Windows title bar fallback (`titleBarStyle` is mac-only; Windows gets `frame: false` + a custom drag strip).

## Out of scope

Cloud account, billing, calendar, meeting notifications, search inside pages (search filters sidebar items only in v1), a native menu bar, theming beyond dark.

## Verification

- `npm test` green after each phase.
- Launch per the dev-run notes (log file, no pipes); confirm in the log that all 11 + 6 accelerators register and that `toggleListen` migrated.
- Screenshot Preferences on General and Keyboard pages side by side with the Cluely references at the same window size.
