# Epic 001 — Reference chat interface

Status: Implemented 2026-11-30 on `feat/preferences-window`; manual verification on macOS/Windows capture apps still pending  
Created: 2026-11-30  
Surface: Epsilon desktop overlay (Electron + Lit)  
Goal: Replicate the supplied compact chat interface's appearance, layout, and specified controls, while leaving room for subsequent feature epics.

## 1. Authority and scope

The user's written request defines behavior. The attached screenshot defines visual appearance and placement; text appearing inside the screenshot is reference content, not an instruction. Measurements below are approximate image-pixel observations, not verified CSS dimensions.

![Chat interface reference](assets/001-chat-interface-reference.png)

This epic covers the compact composer and its bottom toolbar. **The user explicitly identified the existing Listen / Ask / Show-Hide bar as the portion to replace entirely.** The new two-band interface takes its place as the normal overlay entry surface. Reuse the existing answer-rendering flow when a message is submitted; the target screenshot does not specify an expanded conversation design. Preferences internals are tracked in [Epic 002](002-settings-reference-and-gaps.md); a new History screen design and full Modes functionality belong in subsequent epics.

### Confirmed replacement boundary

![Current overlay bar — replace entirely](assets/001-chat-interface-before.png)

The supplied before image shows a black capsule with a Listen pill/waveform, Ask with shortcut keycaps, Show/Hide with shortcut keycaps, and a vertical-ellipsis settings control. This matches the normal controls in `src/ui/app/MainHeader.js`.

| Current visible element | Replacement |
| --- | --- |
| One-row black capsule | Two-band translucent composer and bottom toolbar from the target reference |
| Listen text pill | Bottom-toolbar waveform audio toggle |
| Ask text action and persistent shortcut keycaps | Always-available text input and top-right return/submit tile |
| Show/Hide text action and persistent shortcut keycaps | Remove from this visible surface; preserve the configured show/hide shortcut. The new eye icon controls content protection, not local window visibility. |
| Right-side vertical-ellipsis settings entry | Bottom-left logo opens Preferences |

Do not leave the old bar above, below, or beside the new composer, retain it as a second normal overlay, or limit this work to reskinning the expanded Ask response window. Remove obsolete controls and hover-menu entry handlers from the normal header path. Preserve their useful underlying services, shortcut actions, and separate onboarding/permission flows. Before retiring the old settings entry, ensure model/provider configuration remains reachable: Epic 002 identifies that the corresponding Preferences pages currently contain placeholders.

The existing [Preferences design](../docs/superpowers/specs/2026-11-30-preferences-window-design.md) also proposes a chat toolbar. For this compact surface, this newer request takes precedence: the image button is a persistent **Use screen toggle**, Modes is an **icon-only placeholder**, and the trailing action is **History**. Do not inherit that older document's screenshot-attachment button, functional mode picker, or New Chat placement here.

## 2. Visual specification

### Composition

The reference is 1382 × 206 pixels: a wide, short, rounded overlay with two stacked bands. Landscape scenery is visible through the surface. Treat that scenery as desktop content behind the overlay, not an illustration to embed into the production UI.

```text
╭─────────────────────────────────────────────────────────────────────────╮
│ Ask anything about your screen                                    [ ↵ ] │
├─────────────────────────────────────────────────────────────────────────┤
│ [Logo]                  [Image] [Eye] [Modes] │ [Audio]     History [ ↓ ] │
╰─────────────────────────────────────────────────────────────────────────╯
```

The diagram shows the screenshot's text. The implementation copy decision is recorded in section 4.

- **Container:** dark translucent glass, approximately 32–36 px outer corner radius in the reference; clip both bands to the same rounded shell. No conventional title bar, heading, visible outer border, or additional navigation within this captured surface.
- **Top band:** approximately 110 px tall, visibly lighter gray than the toolbar. Input text sits about 36 px from the image's left edge, around y=55. Keep the input borderless, transparent, and vertically centered with generous empty space.
- **Bottom band:** approximately 96 px tall, starting near y=110; use a substantially darker translucent fill. The seam is primarily a change in fill, not a heavy horizontal rule. All controls share a centerline near y=158.
- **Typography:** system sans-serif, visually close to SF Pro; placeholder roughly 30 px with medium weight and muted light-gray color. History roughly 25 px, medium weight. These are reference-image sizes; calibrate actual logical sizes against display scale.
- **Icons:** restrained monochrome artwork. Image, eye, logo, return, and arrow use rounded strokes; Modes uses four filled rounded squares in a 2×2 grid; audio uses a short series of vertical waveform bars. Avoid emoji and mismatched stroke weights.
- **Emphasis:** screenshot's image icon is bright white; logo, eye, Modes, and audio are muted gray. This is visual evidence only, not proof of their underlying on/off states.
- **Materials:** begin with a light translucent neutral upper fill and darker translucent neutral lower fill, then compare over the reference backdrop. Exact alpha, blur radius, font, and shadow cannot be recovered from one screenshot. Use native desktop translucency where supported, with a readable tinted fallback. CSS backdrop blur alone may not blur content outside the Electron window.
- **Feedback:** use subtle neutral hover and pressed fills, a visible keyboard focus indicator, and a clear on/off icon treatment. Keep default screenshot appearance uncluttered. Tooltips appear only on hover or keyboard focus and must fit within the window's clipping strategy.

### Placement and approximate dimensions

Coordinates are relative to the top-left of the supplied image. Preserve alignment and spacing relationships when mapping to device-independent units.

| Element | Reference position / size | Layout rule |
| --- | --- | --- |
| Input | Left inset ~36; center y~55 | Fill remaining top-row width; reserve space for submit |
| Submit | x~1296, y~22; 64×64; radius ~17 | Right inset ~22; pale translucent tile with centered return arrow |
| Logo | Center ~(68, 158); glyph ~36×36 | Far left of bottom row; invisible larger hit area |
| Use screen | Center ~(565, 158); glyph ~34×34 | First control in central toolbar |
| Detectability | Center ~(649, 158); glyph ~36×26 | ~84 px after image icon center |
| Modes | Center ~(733, 158); glyph ~28×28 | ~84 px after eye icon center |
| Divider | x~778; y~138–178 | Thin, low-opacity vertical line before audio |
| Audio | Center ~(823, 158); glyph ~38×34 | To the right of divider; aligned to the other icons |
| History label | x~1189, center y~158 | Trailing group, preceding arrow tile |
| History arrow | x~1292, y~130; 56×56; radius ~16 | Right inset ~34; dark rounded tile with down arrow |

Use a three-region bottom row: leading logo, central controls, trailing History. Center the control group around the shell midpoint; do not distribute every item evenly across the full width. Use flexible side regions and an explicit central group gap. Keep the History label and tile together. Do not place History beneath the overlay as a third row.

### Window sizing and accessibility

- Verify screenshot scaling before treating 1382×206 image pixels as the window's logical dimensions. Start with the reference aspect ratio (~6.7:1), then calibrate at the target display scale.
- At narrower widths, reduce flexible empty space first. Keep input and submit unobstructed and preserve toolbar order. Establish a minimum window width before controls collide; do not silently remove buttons or invent a mobile layout.
- Provide at least a 44×44 logical-pixel interaction target for enabled icon controls where the calibrated layout permits. Glyph size and hit-area size are separate.
- Keep interactive elements outside Electron drag regions. Reserve empty shell space for dragging using the existing window movement conventions.
- Use semantic buttons, accessible names, tooltips, and `aria-pressed` for toggles. Keep focus order: input → submit → Preferences → Use screen → detectability → audio → History. Modes remains noninteractive for this phase.
- Keep text and control contrast readable over both bright and dark desktop backgrounds, using a stronger surface tint for reduced-transparency preferences if necessary. Honor reduced motion.

## 3. Control behavior

| Control | Required behavior | State / feedback |
| --- | --- | --- |
| Bottom-left logo | Open Epsilon's Preferences screen. Default macOS shortcut: `Cmd+,`. | Tooltip/accessibility name: `Preferences`; show the currently configured shortcut where available. Use the existing Epsilon brand asset unless a replacement is supplied. |
| Image icon | Toggle **Use screen**. Enabled means chat uses screen context to gather information; disabled means screen context is not automatically used. | Distinct pressed/unpressed treatment and `aria-pressed`. Suggested tooltips: `Use screen: On` / `Use screen: Off`. This is not an image-upload action. |
| Eye icon | Toggle detectability of the entire feature. | Map to the app's existing content-protection state, with explicit labels such as `Screen capture protection: On` / `Off`. Keep the overlay usable locally in both states. |
| Four-square Modes icon | Render the icon in the specified position only. | No picker, modes engine, preset selection, or click behavior in this epic. Optional explanatory tooltip: `Modes — coming later`; exclude it from normal tab order. |
| Waveform icon | Start or stop an audio session. | Reflect the real session state: idle, starting, active, stopping, error. Suggested labels: `Start audio session` / `Stop audio session`. Prevent duplicate transitions while pending. |
| History label + down-arrow tile | Open chat/session history. | Treat label and tile as one action with accessible name `History`. The exact destination/presentation is not provided; proposed first integration is the existing local activity view. |
| Top-right return-arrow tile | Proposed behavior: submit the typed question through the existing Ask flow. | The screenshot shows this control, but the user did not describe it. Disable for whitespace-only input; prevent duplicate submissions. Confirm Enter/newline behavior before changing current keyboard semantics. |

Interpret “system preference screen” as the existing **Epsilon Preferences** window, consistent with the repository and `Cmd+,` convention. Do not route the logo to macOS System Settings; OS permission settings remain part of permission recovery only. This interpretation is provisional if later clarified.

Detectability is distinct from hiding the window locally, click-through, and auto-hide on screen sharing. Use the existing content-protection mechanism across applicable Epsilon windows, including windows created after the toggle changes. Keep the toolbar and Preferences state synchronized. Verification must record actual supported capture behavior on each target platform; the UI must not claim universal undetectability.

## 4. Screen-context state and copy

There is a source discrepancy to preserve explicitly:

| Source / state | Exact text |
| --- | --- |
| Screenshot | `Ask anything about your screen` |
| User description: Use screen enabled | `Ask or search anything` |
| User description: Use screen disabled / default | `Ask or search anything` |

**Working plan:** honor the written request and use `Ask or search anything` in both states. Treat the user's “hover text in the chat” as the input placeholder, since that is the text visible in the reference; reserve tooltips for the buttons. Keep placeholder copy centralized so a later clarification can change it without changing capture logic. Do not silently invent different enabled/disabled wording. The word “search” alone does not authorize a new web-search backend.

Screen-context implementation requirements:

1. Add a real `useScreenContext` state in the main-process Ask service and expose it through a narrow preload/IPC interface. The renderer must display the authoritative state.
2. On submit with Use screen enabled, capture current screen context via the existing screenshot pipeline. Proposed scope is capture per question, not continuous background recording.
3. On submit with Use screen disabled, do not capture or attach an automatic screenshot. Prevent previously pending screenshots from leaking into that send. Centralize this check so alternate Ask entry points cannot bypass it.
4. Preserve typed text and chat history when toggling. Changing the toggle affects subsequent requests; it cannot retract context already sent.
5. Handle permission denial/capture failure without showing a false active state. Keep the draft and provide a retry or text-only recovery path.
6. Decide how the separate manual-screenshot shortcut interacts with this toggle before implementation; proposed rule: a deliberate manual capture explicitly re-enables screen context and visibly shows the attachment. Never include an attachment while the UI still says Use screen is off.

Initial default, persistence across app restarts, and multi-display selection remain open. Read existing behavior before selecting defaults; the screenshot does not establish them.

## 5. Repository integration plan

These are current integration points, not instructions to rewrite unrelated work. Preferences and shortcut changes are already present in the working tree; build on them and preserve ongoing edits.

| Area | Existing files | Planned integration |
| --- | --- | --- |
| Composer and response view | `src/ui/ask/AskView.js` | Reuse the Ask input/send and streaming logic as needed for the replacement header composer; retain the expanded response flow without duplicating the compact toolbar. Extract shared components if useful. |
| Overlay entry and routing | `src/ui/app/MainHeader.js`, `src/ui/app/EpsilonApp.js` | Replace the identified normal header bar entirely with the compact shell. Resolve window/component ownership while preserving onboarding and permission entry states. |
| Window layout and material | `src/window/windowManager.js`, `src/window/windowLayoutManager.js`, `src/ui/styles/glass-bypass.css` | Match shell bounds, clipping, native translucency/fallback, and drag behavior. Reuse content protection. |
| Preferences | `src/ui/preferences/PreferencesView.js`, `src/bridge/windowBridge.js` | Call the existing `preferences:open` action from the logo. |
| Keyboard actions | `src/features/shortcuts/actions.js`, `src/features/shortcuts/shortcutsService.js` | Reuse `toggleSettings`, which already defaults to `Cmd+,` / `Ctrl+,`. Inspect current toggle-vs-open behavior and align it with the requested Preferences-opening behavior without breaking custom bindings. |
| Screen-aware questions | `src/features/ask/askService.js` | Gate both automatic capture and pending attachment consumption. Current `sendMessage` uses a pending screenshot or captures automatically; a UI-only toggle would not satisfy this request. |
| Renderer/main bridge | `src/preload.js`, `src/bridge/featureBridge.js`, `src/bridge/windowBridge.js` | Add only the needed state getters/setters/events; reuse existing Preferences, content-protection, Ask, and audio actions. Clean up listeners on unmount. |
| Audio | `src/features/listen/listenService.js`, `src/ui/listen/audioCore/` | Reuse session lifecycle and permission handling; render the waveform state from service updates. |
| History | `web/app/activity/page.tsx`, existing Ask/session repositories | Reuse local history data and existing navigation if suitable; keep a future dedicated History surface separately scoped. |

Keep service logic and persistence in the main process, with the renderer handling presentation. Use the current local SQLite architecture; do not introduce cloud storage or accounts for this epic.

## 6. Implementation sequence

### Phase 1 — Lock the compact surface contract

- [ ] Resolve the open choices in section 8 before implementing dependent behavior.
- [ ] Calibrate screenshot scale, target logical window size, and minimum width.
- [ ] Plan replacement of the normal `MainHeader` bar and its integration with the Ask window; no duplicate old bar or compact toolbar remains.
- [ ] Resolve the Preferences model/provider access dependency before retiring the old ellipsis/hover-menu entry.
- [ ] Identify reusable logo and matching SVG icons; record any visual differences from the reference logo.
- [ ] Centralize spacing, radii, surface tints, type sizes, and control state styles.

### Phase 2 — Build appearance and placement

- [ ] Create the two stacked glass bands and correctly clipped rounded container.
- [ ] Match input inset, return tile, logo anchoring, centered icon group, divider, and trailing History group.
- [ ] Add focused, hovered, pressed, disabled, and pending styles without changing the resting composition.
- [ ] Render the Modes placeholder only.
- [ ] Make the shell draggable without interfering with typing or button activation.

### Phase 3 — Connect controls and state

- [ ] Connect logo and configured Preferences shortcut to the same destination.
- [ ] Implement the screen-context toggle through the service, IPC, and renderer layers.
- [ ] Connect the eye icon to content protection and synchronize all relevant surfaces.
- [ ] Connect waveform start/stop to actual audio state, including permission/error recovery.
- [ ] Wire History to the agreed destination and preserve the current draft on navigation.
- [ ] Connect submit to the existing Ask flow and preserve streaming/error handling.

### Phase 4 — Verify and hand off

- [ ] Compare screenshots at a matched reference scale over a comparable desktop background, then check a bright and a dark background and the minimum supported width.
- [ ] Verify focus, tooltips, hit targets, text contrast, reduced motion/transparency, and drag boundaries.
- [ ] Add focused behavior tests for screen gating (including stale attachments and alternate submit paths), shared protection state, audio transition guards, and Preferences shortcut parity.
- [ ] Manually verify permissions, capture protection, and new-window behavior on supported macOS and Windows configurations. Record tested capture applications rather than assuming coverage.
- [ ] Run the relevant test suite and renderer build once implementation exists; inspect for regressions in current Preferences and shortcuts work.

## 7. Acceptance criteria

- [ ] The supplied before-state Listen / Ask / Show-Hide / ellipsis bar is entirely replaced in the normal overlay; the new composer occupies its role, rather than becoming an additional window beneath it.
- [ ] Show/hide shortcuts, audio service behavior, provider configuration access, and onboarding remain available after the old visible controls are removed.
- [ ] At the calibrated reference size, the shell has two bands, the same control order, a centered middle group, and History at the bottom right.
- [ ] The desktop remains visible through the overlay; no landscape is baked into production assets.
- [ ] Input, icons, button tiles, divider, radii, and muted/bright hierarchy visually match the reference within recorded platform/material limitations.
- [ ] The logo and default `Cmd+,` open Epsilon Preferences; existing custom shortcut bindings remain respected.
- [ ] Use screen changes actual question context. Off sends no new screen capture or pending screenshot, while preserving draft and chat state.
- [ ] Placeholder behavior follows the explicit copy decision in section 4 or a recorded later clarification.
- [ ] The eye control changes the shared content-protection state and stays synchronized with Preferences without hiding the interface from its user.
- [ ] Modes displays only its icon and cannot open unfinished functionality.
- [ ] Audio starts/stops once per action and accurately reflects pending, active, idle, and failed states.
- [ ] History opens the agreed history destination without discarding the current draft.
- [ ] Submit uses the existing Ask flow, avoids empty/duplicate requests, and does not regress answer streaming.
- [ ] All enabled actions work with keyboard and pointer input; the layout remains usable at its supported minimum width.

## 8. Open decisions and future epics

Resolved at implementation (2026-11-30), each with the working assumption below unless noted:

- Copy: `Ask or search anything` in both states, as the placeholder; one constant in `MainHeader.js`.
- Use screen defaults to on (the pre-toggle behavior) and persists in the settings store (`useScreenContext`). Capture is per question, from the display `screencapture` / the first `desktopCapturer` source picks, as before.
- A manual screenshot (⇧⌘S) turns Use screen back on and shows `Screen attached`; turning it off drops any pending capture.
- The eye maps to the shared content-protection flag; every window is told on change, so Preferences and the overlay agree. The icon is literal: eye-off while protected.
- History opens the local activity view in the bundled web app in the default browser; the draft stays in the composer.
- Enter sends; Shift+Enter is left alone. The Ask window keeps its own follow-up input.
- `Cmd+,` opens and focuses Preferences (it no longer toggles), matching its label.
- The logo is an ε in a ring (user request), 22 px, same stroke as the other icons.
- Models and Modes still live in the old overlay menu; the Preferences Models/Modes pages gained an `Open model menu` button so the ellipsis entry could be retired.
- Window: 692×104 logical (the reference at 2×); shell min width 480.
- Follow-up (2026-12-01): the Ask window is a response-only panel in the composer's style; its own input is gone. `Cmd+R` clears the thread, hides the panel and focuses the composer with an empty draft; `Cmd+Enter` sends the composer's draft, or a screen-only question when the draft is empty and Use screen is on. The old overlay settings popover was deleted; every overlay surface (answer panel, listen panel, palette, onboarding cards) reads the shared tokens in `src/ui/styles/tokens.js`.

| Decision | Working assumption / next step |
| --- | --- |
| Identical text in both toggle states | Use the written `Ask or search anything` for both; clarify if enabled should instead match the screenshot. |
| “Hover text” meaning | Treat as placeholder; clarify if a literal input tooltip was intended. |
| Preferences destination | Existing Epsilon Preferences, not OS System Settings. |
| Default Use screen state and persistence | Unspecified; choose explicitly rather than infer from icon brightness. |
| Capture timing and monitor choice | Proposed per-question capture; establish which display supplies context. |
| Manual screenshot interaction | Proposed explicit re-enable with visible attachment; resolve before changing the existing shortcut. |
| Detectability scope | Existing content protection across Epsilon windows; establish supported capture contexts and verified behavior. |
| History interaction | Proposed existing local activity destination; confirm whether reference behavior is a dropdown, expanding panel, or separate screen. Label and arrow share one action provisionally. |
| Return button / keyboard semantics | Proposed submit; preserve current behavior until Enter and multiline expectations are specified. |
| Screenshot scale and exact logo | Confirm logical dimensions; use Epsilon branding in the same position pending additional assets. |

Future epics can cover Modes and presets, expanded chat/thread UI, dedicated History browsing, additional Preferences screens, and detailed audio-session presentation. Add new references and requirements without silently expanding this compact-interface epic.
