---
name: mobile-design
description: 'Native iOS and Android mobile design engineering ONLY: thumb-zone ergonomics, 48dp/44pt touch hitboxes, Reanimated 120Hz worklets, FlashList, expo-haptics, OLED vs high-contrast surfaces, Dynamic Type, and iOS/Android platform idioms. Do NOT activate for responsive mobile web or browser CSS.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - 60fps-animation
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'native-mobile-design'
  - 'ios-android-ergonomics'
  - 'mobile-hig-material'
  - 'react-native-design'
---

# Mobile Design — Native iOS & Android Ergonomics Reference

Authoritative craft and ergonomics guide for **native mobile applications** (React Native, Expo, iOS, Android). See `references/domains/mobile/mobile-ergonomics-hig.md` for detailed platform checklists.

## Scope & Strict Non-Activation

- **Activate ONLY when:** Designing or reviewing **native mobile** screens, gestures, haptics, lists, and platform conventions (iOS/Android/React Native/Expo).
- **DO NOT activate when:** Designing responsive websites, mobile browser breakpoints (`@media (max-width: 768px)`), CSS `@container` queries, or web PWAs (route those to `adapt` or `ui-responsive-engineer`). For Swift/SwiftUI code, route directly to `swiftui-expert`.

## Precedence (T1–T7)

**T1** Native safety & offline/error recovery > **T2** Mobile accessibility (VoiceOver/TalkBack, `>= 44x44pt` iOS / `>= 48x48dp` Android targets, Dynamic Type / `maxFontSizeMultiplier` without truncation, contrast `>= 4.5:1`, `useReducedMotion`) > **T3** Brand & dark/light theme tokens (never force `#000000` OLED if light mode or brand surface is specified) > **T4** Task utility & one-handed reachability > **T5** Platform HIG / Material 3 conventions > **T6** Tactile polish > **T7** Generic defaults.

## 1. Thumb Zones & Touch Target Ergonomics

- **Thumb arc & dead zone:** Place primary CTAs, bottom tab bars, and frequent filters in the natural bottom 40% reach zone; keep destructive/rare actions in the top 25% dead zone or behind confirmation sheets.
- **Hitbox floor (`44pt` / `48dp`):** Visual icons can stay `20–24px`, while `Pressable` expands the touch region via `padding`, `minWidth`/`minHeight`, or `hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}`.
- **Debouncing accidental taps:** Allow a brief `100–150ms` intent buffer / disable double-taps on async submits during transition frames to prevent mis-taps.

## 2. 120Hz Worklets, Gestures, Media & List Recycling

- **FlashList over ScrollView:** Always virtualize variable/long feeds with `FlashList` (`estimatedItemSize`, `keyExtractor`, `getItemType`)—never `ScrollView` for dynamic collections.
- **Image caching & re-render hygiene:** Prefer `expo-image` (`blurhash` placeholder, disk cache) over uncached `react-native` `Image` in feeds, and keep list rows lean with `React.memo`, stable callbacks, and granular store selectors.
- **Reanimated 3 worklets:** Run gesture & spring responses on the UI thread (`transform`, `opacity` only). Never mutate `width`/`height`/`top`/`left` per frame, mark helper functions `'worklet'` when invoked inside worklets, bridge back to JS only on gesture completion via `runOnJS`, and call `cancelAnimation(sharedValue)` on unmount.
- **Gesture Handler v2:** Prefer `Gesture.Pan()` / `Gesture.Tap()` inside `GestureHandlerRootView` over legacy `PanResponder`.
- **Platform style hygiene:** Centralize iOS/Android branches via `Platform.select` or platform files rather than embedding dynamic `Platform.OS` conditionals inside static `StyleSheet.create` assumptions.

## 3. Native Platform Conventions (iOS vs Android)

- **Safe areas & cutouts:** Always consume `useSafeAreaInsets()` (iOS Dynamic Island / home indicator; Android edge-to-edge system bars via `StatusBar.currentHeight` or safe-area insets—never hardcode `24dp`).
- **Dual-pane foldables/tablets:** Switch layouts reactively via `useWindowDimensions()` (`width >= 600`).
- **iOS idioms:** `presentation: 'formSheet'` bottom sheets, SF Symbols / vector equivalents, calibrated `expo-haptics` (`Light` for toggles, `Medium` for confirms, `NotificationFeedbackType` for outcomes—never spam haptics), and translucent blurs only where legibility stays `>= 4.5:1`.
- **Android idioms:** Material 3 elevation & ripple feedback, predictive back-gesture compatibility, `shortEdges` cutout mode, and `expo-splash-screen` readiness gating (never hardcoded `setTimeout` delays).
- **Dynamic Type:** Let `<Text>` scale with system accessibility font sizes; ensure buttons/cards wrap or grow vertically (`minHeight` rather than fixed `height`) so 200% system text never clips.

## 4. On-Device AI & Async Native UX

- Stream partial tokens or show layout-matched skeletons immediately; clearly mark low-confidence outputs and require explicit user confirmation before external side-effects.
- Wrap local inference (CoreML, TFLite, ONNX) in `try/catch` with graceful cloud or error recovery (`edge-ai-mobile` owns model runtime specifics).

## Capability-Aware Fallbacks & Failure Handling

- **No device/emulator:** Verify Reanimated worklet hygiene (`cancelAnimation`, `runOnJS`), `FlashList` props, `useSafeAreaInsets()`, and `hitSlop`/touch sizes statically (`tsc` + lint); mark 120Hz frame pacing and Android emulator haptics (not supported on emulators) as `UNVERIFIED_NO_DEVICE`.
- **Missing optional native packages:** Fall back cleanly to built-in `FlatList` / `Pressable` / `Platform.select` rather than assuming unverified third-party native modules.

## Verification Criteria

1. Task confirmed as native mobile (zero activation on web CSS viewports).
2. Touch targets >= `44pt`/`48dp` (`hitSlop` or `minHeight`/`minWidth`), Dynamic Type wraps cleanly without fixed-height clipping.
3. Dynamic lists use `FlashList`/`FlatList`; animations stay on UI thread (`transform`/`opacity`) with unmount cleanup and reduced-motion guard.
4. `useSafeAreaInsets()` and `useWindowDimensions()` protect cutouts and foldables; no `console.log` left in production paths.
