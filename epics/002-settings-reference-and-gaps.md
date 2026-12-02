# Epic 002 — Settings reference and gap analysis

Status: Implemented 2026-11-30 on `feat/preferences-window` (shell restyle, General states, Models page); Calendar, Billing, account and Meetings deferred  
Created: 2026-11-30  
Surface: Existing Electron/Lit Preferences window, primarily General  
Intent: Bring the existing settings surface closer to the supplied reference, emphasizing what is missing or different instead of rebuilding what already exists.

## 1. Reference and evidence boundary

![Target settings / General page](assets/002-settings-reference.png)

The user's request establishes the desired appearance and asks for gaps to be documented. Screenshot labels, identity, version, switch positions, and commercial claims are reference content, not instructions to create accounts, change defaults, or introduce payment features.

This assessment compares the screenshot with the current working-tree source, including the existing uncommitted Preferences implementation. It is **not a live rendered comparison**: runtime alignment, OS window chrome, and actual updater/capture behavior still need verification during implementation. The source observations below distinguish concrete differences from proposed behavior and future product decisions.

Related plans: [Epic 001 — Chat interface](001-chat-interface.md) and the [earlier Preferences design](../docs/superpowers/specs/2026-11-30-preferences-window-design.md). The older design says “proposed, not yet implemented,” but several parts now exist in code; do not use its status as an implementation inventory. This epic refines the existing shell around the newly supplied visual reference.

## 2. Highest-priority gaps

1. **The shell is present, but Models, Modes, and Privacy are still placeholder pages.** Their sidebar entries render explanatory text instead of controls. Models and Modes copy points users back to the overlay gear menu, although the visible entry is an ellipsis and Epic 001 will replace it. Model/provider access must have a working destination before that old entry is retired.
2. **Cross-window settings synchronization is incomplete.** General subscribes to `settings-updated`, but `windowManager.setContentProtection()` changes the windows without broadcasting that state. The new chat eye toggle could leave an already-open General page stale. The settings service's default notification targets are also `settings` and `main`, not `preferences`; audit each setting's event path.
3. **The General rows differ materially.** The reference shows Undetectability, Open at login, and Meeting notifications, in that order. Current General shows Invisibility, Auto-hide on screen share, Open at login, and Automatic updates. Meeting notifications and their calendar/scheduling dependencies are missing from the inspected desktop implementation.
4. **The visual structure is similar, but the geometry and styling differ.** The sidebar is flush with a divider rather than inset and rounded; search and navigation-arrow controls are less pill-shaped; icon artwork is mostly outlined rather than the reference's stronger filled glyphs; row separators span the full card instead of being inset. The window/card palette is cooler than the reference.
5. **Account, Calendar, Security, Billing, upgrade promotion, and the visible Meetings quota fragment are not equivalent to current features.** Record these as explicit parity gaps. Some are deliberate differences in Epsilon's current local, account-free product, not evidence that payment or account services should be added as part of a visual pass.

## 3. Existing foundation to retain

| Area | What the current source already provides | Evidence |
| --- | --- | --- |
| Dedicated window | Resizable Preferences; 980×720 default, 820×560 minimum; macOS inset titlebar and native traffic lights; hide-on-close behavior | `src/window/windowManager.js`, `preferences` creation branch |
| Sidebar and page routing | Search, identity block, selected navigation rows, footer, General/Models/Modes/Keyboard/Privacy/About routes | `src/ui/preferences/PreferencesView.js` |
| Navigation history | Back/forward buttons, disabled endpoint states, in-memory page history, keyboard navigation, deep-link support | `PreferencesView.js` |
| General hero | Centered gray gear tile, title, description, rounded surface | `PreferencesView.js` |
| Software update | Runtime app version, Check for updates action, pending label, latest/available/error/dev-build result copy | `src/ui/preferences/GeneralPage.js`, `src/bridge/featureBridge.js` |
| Settings actions | Content protection, auto-hide, login launch, and automatic-update controls with preload/IPC bindings | `GeneralPage.js`, `src/preload.js`, `featureBridge.js` |
| Shared components | Cards, rows, icon tiles, switches with accessible state, secondary buttons, focus outlines | `src/ui/preferences/components.js`, `icons.js` |
| Keyboard and About | Dedicated page implementations rather than placeholder cards | `src/ui/preferences/KeyboardPage.js`, `AboutPage.js` |

These are source-backed capabilities, not a claim that all runtime paths have been tested. Keep them while closing the gaps.

## 4. Target appearance and placement

### Layout and measurements

The reference image is 1722×1358 pixels. A 2× interpretation would be approximately 861×679 logical pixels, but its scale is unverified. Do not blindly compare screenshot pixels with CSS pixels or double the existing UI. Measure at a matched display scale first.

| Region | Approximate reference image coordinates / size | Implementation implication |
| --- | --- | --- |
| Window | Rounded dark frame; content visible to y~1342 | Preserve native window behavior; match corner treatment without faking OS controls |
| Sidebar | x~14–422, y~14–1330; width ~408; large rounded corners | Inset panel, about 24% of image width, with narrow outer gutter and no prominent vertical divider |
| Traffic lights | Centers near x~56, 96, 136; y~54 | Native macOS controls within the sidebar's upper area; leave clear drag space |
| Search | x~38, y~102; ~360×56 | Full-width pill inside sidebar, search icon at left, muted placeholder |
| Identity block | Avatar x~50, y~198; ~72×72; text begins x~142 | Avatar plus two lines; substantial gap above first nav item |
| Selected General row | x~38, y~310; ~360×72 | Soft gray rounded selection; icon tile and text centered vertically |
| Sidebar icon tiles | ~44×44; x~58; successive row centers ~76 px apart | Colored rounded tiles, subtle depth, consistent baseline and label alignment |
| Back/forward control | x~462, y~14; ~162×72 | Single pill with central divider and dim unavailable arrows; aligned with main content left edge |
| General hero | x~462, y~122; ~1220×366; radius ~36 | Large centered introduction card with breathing room; main right margin ~40 |
| Hero gear tile | x~1016, y~170; ~112×112 | Gray vertical gradient, top highlight, soft shadow, solid white gear silhouette |
| Hero text | Title around y~320; supporting copy around y~378–430 | Title ~44 image px; description ~24; centered two-line supporting text |
| Software Update card | x~462, y~572; ~1220×128 | Section label above; icon and two text lines left, compact button right |
| Update button | x~1400, y~610; ~248×52 | Quiet dark fill and rounded corners; label `Check for updates` |
| Preferences card | x~462, y~800; ~1220×384 | Three rows at ~128 image px each; trailing switches aligned on one vertical axis |
| Row separators | x~494–1650; y~927 and ~1055 | Inset from card edges, subtle low-contrast rules |
| Switches | ~64×38; right edge ~1650 | White knob, gray off track, cyan-blue on track; vertically centered |
| Upgrade panel | x~38, y~1055; ~360×160 | Blue gradient promotional card anchored above footer; feature/content decision required |
| Footer | Divider near y~1248; logo/name below | Low-contrast brand row pinned near sidebar bottom |
| Meetings section | Label around y~1242; next card begins y~1284 | Main content scrolls; only the top of the next card is visible |

### Style contract

- Use the reference's warm charcoal layers: window darkest, sidebar/cards slightly lighter, selection and controls lighter again. Current tokens use cool `#1e1e20` / `#262628`; retune against the image rather than assume exact matching values from visual inspection.
- Prefer low-contrast surface changes over outlined boxes. Current hero/cards carry explicit hairline borders; soften these to match the reference.
- Use system sans-serif; white primary text, medium-gray navigation/section labels, quieter descriptions. Match relative size and line height after scale calibration. Preserve Epsilon naming and the actual runtime version.
- Match rounded search, navigation capsule, selected sidebar item, cards, and icon tiles separately; avoid applying one radius everywhere.
- Reference navigation tiles use gray General/Keyboard/Security, red Calendar, purple Modes, green Billing, blue About. Existing gray/purple/blue tiles can be refined; new colors alone do not imply new functional pages.
- Preserve a fixed sidebar and top navigation area with independently scrolling main content. Keep the footer anchored; handle shorter windows without overlapping nav items or any future bottom card.
- Do not assume content below the crop. Only the Meetings heading, top of a Free meetings row, and `2/3` are visible. Their full layout and semantics are unspecified.

## 5. Gap register — visual fidelity

Priority means implementation order: P1 affects the main composition; P2 is a detail pass. All findings here are based on source versus the screenshot, pending rendered comparison.

| ID | Priority | Current implementation | Reference gap / planned change |
| --- | --- | --- | --- |
| V1 | P1 | Fixed 224 px sidebar; flush panel with right border; 980×720 window | Calibrate window proportions and sidebar width; introduce the inset, rounded sidebar and main-content gutter |
| V2 | P1 | Search height 32, radius 8; back/forward group radius 10 with 32×28 buttons | Reference controls are pill-shaped; adjust radii, padding, and placement at the calibrated scale |
| V3 | P1 | Hero tile 64×64, heading 28, body 15; page max-width 760 | At a provisional 2× scale, reference tile is ~56, heading ~22, body ~12, main width ~610. Existing UI is not simply “too small”; tune proportions and whitespace as a set |
| V4 | P1 | General has four rows; extra auto-hide row sits between protection and login | Match the intended primary-row order; keep Epsilon extras accessible in a secondary group rather than silently deleting them |
| V5 | P2 | Generic outline gear and key; nav tiles use flat fills | Add reference-matching filled glyph variants and subtle tile gradients/highlights; retain existing reusable SVG system |
| V6 | P2 | Shared cards have full-width slotted row borders | Inset divider rules to the reference's interior alignment; verify shared Keyboard/About cards are not unintentionally changed |
| V7 | P2 | Row tile 36×36; switch 40×24; button height 32; nav text 15 | Compare against reference at confirmed scale (provisional targets ~28 tile, 32×19 switch, 26 button, ~14 nav text); maintain usable invisible hit areas |
| V8 | P2 | Cool graphite ramp, explicit card borders, blue `#0a84ff` switches | Tune warm neutrals, border contrast, gray off state, and brighter cyan-blue on state |
| V9 | P2 | `Software update` and `Invisibility` labels | Reference uses `Software Update` and `Undetectability`; choose consistent final terminology across General, privacy content, and Epic 001's eye control |

## 6. Gap register — behavior and completeness

| ID | Priority | Evidence / gap | Required follow-up |
| --- | --- | --- | --- |
| F1 | P1 | `renderPage()` implements only General, Keyboard, About; Models/Modes/Privacy use `PENDING_COPY` | Plan real destinations using existing provider/preset services. Prioritize Models access before removing the old header settings entry. Full Modes remains deferred under Epic 001 |
| F2 | P1 | Content protection mutates all windows but emits no dedicated renderer state event; General reloads only on `settings-updated` | Introduce one authoritative protection-state notification or equivalent refresh mechanism, subscribe in chat and Preferences, and clean up listeners. Verify changes in both directions while windows stay open |
| F3 | P1 | Settings notification defaults list `settings` and `main` | Audit service-specific events and recipient filtering; include Preferences where needed. A model-state broadcast already exists, so do not assume every update is missing |
| F4 | P1 | `load()` awaits all General values in one uncaught `Promise.all`; switches start with hardcoded values; setters lack pending/error UI | Show loading before authoritative values arrive, isolate failed reads, disable repeated mutations while pending, retain confirmed values after failure, and offer actionable feedback |
| F5 | P2 | Update check handles returned statuses, but rejected IPC has no visible catch path; success copy promises a background download | Add rejected-request feedback and verify status text against the actual updater lifecycle and automatic-update preference; do not report download completion from a version check |
| F6 | P2 | Search filters sidebar page labels only | Preserve this implemented behavior unless broader settings search is requested. The screenshot proves a search field, not its search scope; optionally plan setting-level results as separate work |
| F7 | P2 | macOS-specific copy remains in General blurbs and login subtitles; window is frameless on non-macOS and shell has no explicit Windows titlebar controls | Verify Windows close/minimize/move affordances and platform-aware wording while retaining native macOS traffic lights |
| F8 | P2 | Page animation honors reduced motion, but shared switches/buttons still animate; trailing update status can grow beside a fixed-size button | Extend reduced-motion handling and check long/error strings, zoom, keyboard focus, and minimum-width layout |

Open-at-login is already connected to `app.getLoginItemSettings()` / `setLoginItemSettings()`. Content protection is already connected to all managed windows. These are integration/feedback improvements, not missing backends to recreate.

## 7. Reference features requiring product decisions

The reference sidebar order is **General → Calendar → Modes → Keyboard Shortcuts → Security → Billing → About**. Current Epsilon uses **General → Models → Modes → Keyboard Shortcuts → Privacy → About**. This is a real parity difference and must stay visible in the plan until resolved.

| Reference feature | Current gap | Planning treatment |
| --- | --- | --- |
| Named account + photo + Account Settings | Static Epsilon mark with `Local, no account`; no clickable account block | Preserve visual placement; retain truthful local identity for now. Personal profile/account behavior needs its own specification; do not copy the screenshot's person/name |
| Calendar | No desktop Preferences route or calendar feature found in inspected source | Future epic: define calendar source, permission, event access, and local/provider integration before adding a working destination |
| Meeting notifications | No General row or scheduling service found in inspected desktop source | Future Calendar/notifications work: the reference describes notification one minute before scheduled meetings; define persistence, timezone handling, permission denial, edits/cancellations, deduplication, and wake/restart behavior |
| Security | Privacy occupies the corresponding slot and is a placeholder | Decide whether to rename Privacy to Security or keep the existing label. The screenshot does not reveal Security-page content; do not invent it |
| Billing | No desktop route; web Billing page is an existing static message, not a billing implementation | Track as an explicit parity gap. Define a real payment/product model only if requested later |
| Upgrade to Pro+ card | Missing from sidebar | Major visual difference near the lower left. Decide whether to omit for Epsilon or provide a truthful, separately specified replacement. Do not invent a paid plan just to fill the space |
| Meetings / Free meetings / `2/3` | No equivalent section in General | Cropped reference; quota semantics and reset rules unknown. Do not introduce an artificial limit or hardcode `2/3` |
| Language/audio mentioned in hero description | Not shown as General rows in this crop | Do not treat the description as evidence of controls below the image. Request further reference when defining those sections |

Working scope: reproduce the visual system and layout of the existing settings shell; explicitly track unsupported reference features as deferred. A fully literal reference replica remains incomplete until these product decisions are made. Preserve Models access and Epsilon extras while settling navigation changes.

## 7a. Decisions taken at implementation (2026-11-30)

- Window 900×680 (reference 861×679 at 2×, plus the sidebar gutter); sidebar 208 inset 8 with radius 12; content gutter 20. A real title bar off macOS.
- Palette sampled from the reference: window `#272424`, sidebar `#2c2a2a`, surfaces `#2f2d2d`, controls `#3a3838`, switch on `#00a2e8`. Cards and the Keyboard table lost their outline borders; dividers are inset 16.
- Pills for search, the back/forward capsule, buttons and selects; cards 16, hero 18, tiles 7.
- Sidebar order stays General, Models, Modes, Keyboard Shortcuts, Privacy, About. Calendar, Security, Billing, the upgrade card, the account block and the Meetings quota are deferred, not imitated.
- General: Undetectability and Open at login under Preferences; Auto-hide on screen share and Automatic updates under a second group, Epsilon. Meeting notifications deferred (no scheduler). "Undetectability" is the one term, in the row, the blurb and the overlay's eye tooltip.
- General loads each value on its own, keeps the confirmed value through a failed write, holds a switch while a write runs, and shows an error with Retry under the control. The update check reports a rejected IPC and only promises a background download when automatic updates are on.
- Models is a real page: answer and transcription model selects, cloud providers with add/replace/remove key, local providers as switches. Installing Ollama and Whisper models still happens in the overlay's model menu, linked from the page.
- Settings notifications now target `preferences` too, and the content-protection broadcast from Epic 001 keeps the General switch live.
- Follow-up (2026-12-01): the overlay's old settings popover (`SettingsView`) is deleted. Models gained the Ollama service control, model pulls with progress and Whisper downloads with progress; Modes is a real page for creating, editing and deleting prompt presets (choosing one per conversation is still deferred and the page says so).

## 8. Implementation sequence

### Phase 1 — Resolve fidelity and access boundaries

- [ ] Capture the current General page at a known scale and compare against the saved reference; record exact logical window dimensions.
- [ ] Decide sidebar mapping, identity presentation, upgrade-card treatment, Meetings section treatment, and protection terminology.
- [ ] Keep Calendar/notifications, commercial features, and unseen page designs as separate epics unless explicitly added to scope.
- [ ] Establish a working Models/provider destination before Epic 001 retires the old header settings entry; replace stale gear-menu guidance.

### Phase 2 — Refine the existing shell

- [ ] Update `PreferencesView.js` tokens, inset sidebar, search shape, navigation capsule, hero geometry, and footer spacing.
- [ ] Update `components.js` card separators, row spacing, buttons, and switches at matched scale.
- [ ] Extend `icons.js` with the needed filled variants; avoid replacing the whole icon system.
- [ ] Adjust window bounds/chrome in `windowManager.js` only where the calibrated target requires it.
- [ ] Maintain tab order, visible focus, native window controls, content scrolling, and minimum-size behavior.

### Phase 3 — Make state and content reliable

- [ ] Apply the agreed General-row order and move additional Epsilon settings to a clearly labeled secondary group if needed.
- [ ] Synchronize content protection with Epic 001's eye control and the shared main-process state.
- [ ] Audit settings notifications, initial loading, repeated clicks, and IPC failure recovery.
- [ ] Keep real runtime app version and accurate update lifecycle copy.
- [ ] Complete or explicitly defer placeholder pages; never label them finished because their navigation entries exist.

### Phase 4 — Verify

- [ ] Compare General at matched reference scale plus the current minimum window size; batch any visual fixes and confirm once.
- [ ] Verify back/forward boundaries, selected state, sidebar search/no-results, independent scrolling, long text, and footer positioning.
- [ ] Verify Preferences opened from Epic 001's logo and the configured `Cmd+,` shortcut.
- [ ] Test protection-state synchronization in both directions, load failures, setter failures, and rapid repeated actions.
- [ ] Check login-launch behavior and updater states in an appropriate packaged build; a dev build should truthfully report its limitation.
- [ ] Run relevant behavior tests and the renderer build after application changes; check Keyboard/About for shared-component regressions.

## 9. Acceptance criteria

- [ ] The settings window retains the existing implementation while matching the reference's inset sidebar, rounded controls, hero hierarchy, card alignment, icon treatment, and warm dark palette at a recorded scale.
- [ ] Every reference difference in sections 5–7 is either implemented or explicitly documented as an intentional/deferred difference; no unsupported account, subscription, quota, or notification capability is implied.
- [ ] General controls reflect confirmed state, handle pending/failure states, and stay synchronized with the chat toolbar while both surfaces remain mounted.
- [ ] Open at login and Check for updates use real app/OS state; screenshot switch positions and version numbers are not copied as defaults.
- [ ] Models configuration remains reachable after replacement of the old chat bar; deferred Modes does not become functional accidentally through this epic.
- [ ] Keyboard, About, configurable shortcuts, platform window controls, and existing Epsilon settings remain usable.
- [ ] Content unseen below the cropped Meetings row or inside other reference pages is not presented as a specified design.

## 10. Evidence map

- [Preferences shell and routes](../src/ui/preferences/PreferencesView.js)
- [General page and handlers](../src/ui/preferences/GeneralPage.js)
- [Shared cards, rows, toggles, buttons](../src/ui/preferences/components.js)
- [Current SVG icon system](../src/ui/preferences/icons.js)
- [Window creation and content protection](../src/window/windowManager.js)
- [Preload API](../src/preload.js), [feature IPC and settings broadcasts](../src/bridge/featureBridge.js), [settings notification targeting](../src/features/settings/settingsService.js)
- [Updater lifecycle](../src/index.js), [existing web Billing placeholder](../web/app/settings/billing/page.tsx)

This is a planning artifact. No application behavior or UI implementation was changed as part of creating it.
