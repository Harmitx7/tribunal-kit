---
name: building-native-ui
description: 'Native iOS/Android React Native and Expo UI engineering ONLY: safe-area insets, FlashList virtualization, Reanimated 3 UI-thread worklets, useWindowDimensions, and Platform.select styling. Do NOT activate for responsive mobile web or browser CSS viewports.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - mobile-design
  - react-specialist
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
  - 'react-native-ui'
  - 'expo-native-ui'
  - 'flashlist'
  - 'reanimated-worklet'
---

# Building Native UI — React Native & Expo Component Architecture

Native mobile interfaces run across JS and native UI threads with real device cutouts, hardware gestures, and tight memory budgets. Every component must protect the JS thread and respect iOS/Android platform ergonomics (`references/domains/mobile/mobile-ergonomics-hig.md`).

## Scope & Strict Non-Activation

- **Activate ONLY when:** Editing or architecting **React Native or Expo native mobile components** (`react-native`, `expo`, `expo-router`, `@shopify/flash-list`, `react-native-reanimated`, `react-native-safe-area-context` verified in `package.json`).
- **DO NOT activate when:** Building responsive mobile web layouts, CSS `@media` / `@container` breakpoints, Tailwind browser viewports, or HTML/DOM apps (route those to `adapt` or `ui-responsive-engineer`). Also do not activate for native Swift/SwiftUI (`swiftui-expert`).

## Precedence (T1–T7)

**T1** Native safety & memory stability (virtualized lists, worklet error/cleanup safety) > **T2** Mobile accessibility (VoiceOver/TalkBack labels, Dynamic Type / font scaling, `>= 44pt` iOS / `>= 48dp` Android touch targets, Reduced Motion) > **T3** Explicit product/brand design tokens > **T4** Native navigation & platform conventions > **T5** Design system / NativeWind / StyleSheet tokens > **T6** Motion polish > **T7** Generic defaults.

## Core Native UI Rules

### 1. Safe Areas & Responsive Dimensions

- **Never wrap everything blindly in legacy `SafeAreaView`:** Wrap root in `SafeAreaProvider` and consume `useSafeAreaInsets()` where headers, bottom sheets, or floating actions actually touch notches, Dynamic Island, or home indicators.
- **Reactive window sizing:** Use `useWindowDimensions()` instead of `Dimensions.get('window')` so split-screen, foldables, and orientation changes re-render cleanly.
- **Platform elevation vs shadow:** Use `Platform.select({ ios: ..., android: ... })` (iOS `shadow*` props vs Android `elevation`), and keep `Platform.OS` checks dynamic or in `Platform.select`, not broken inside static assumptions.

### 2. List Virtualization (Protect OOM & Blank Frames)

- Never render unbounded datasets in `<ScrollView>{items.map(...)}</ScrollView>`.
- Prefer `@shopify/flash-list` (`FlashList`) for large/complex feeds with **required** `estimatedItemSize`, stable `keyExtractor`, and `getItemType` for heterogeneous rows. Use `FlatList` only when `FlashList` is not installed and dataset size is modest.

### 3. UI-Thread Animations (Reanimated)

- Never drive interactive drag/scroll physics with `setState` or legacy JS-thread `Animated.timing` across the bridge.
- Keep `useSharedValue` + `useAnimatedStyle` on the UI thread with `react-native-reanimated`, animate GPU-safe properties (`transform`, `opacity`), and check `useReducedMotion()` to snap or shorten non-essential transitions.

```tsx
import { useEffect } from 'react';
import { Pressable, Text } from 'react-native';
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';

export function TactileCard({ label, onPress }: { label: string; onPress: () => void }) {
  const scale = useSharedValue(1);
  const reducedMotion = useReducedMotion();

  useEffect(() => () => cancelAnimation(scale), [scale]);

  const animStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return (
    <Pressable
      accessibilityRole="button"
      onPressIn={() => {
        scale.value = reducedMotion ? 0.98 : withSpring(0.97, { damping: 18, stiffness: 320 });
      }}
      onPressOut={() => {
        scale.value = reducedMotion ? 1 : withSpring(1, { damping: 18, stiffness: 320 });
      }}
      onPress={onPress}
      style={{ minHeight: 48, minWidth: 48 }}
    >
      <Animated.View style={animStyle}>
        <Text>{label}</Text>
      </Animated.View>
    </Pressable>
  );
}
```

### 4. Expo Router Integration

For file-based native navigation (`app/_layout.tsx`, route groups `(auth)/`, dynamic `[id].tsx`, typed `<Link>` and `router.push`), follow `references/domains/mobile/expo-router-v4-navigation.md` or pair with `expo-router-v4`.

## Capability-Aware Fallbacks & Failure Handling

- **Verify `package.json` first:** Do not import `@shopify/flash-list`, `react-native-reanimated`, or `expo-router` if absent—fall back to `FlatList` (`removeClippedSubviews`, `windowSize`) or standard React Navigation while noting the upgrade path.
- **No iOS/Android simulator available:** Run TypeScript (`tsc --noEmit`) and ESLint/lint_runner checks, and explicitly report device FPS, safe-area inset rendering, and gesture feel as `UNVERIFIED_NO_SIMULATOR`.

## Verification Criteria

1. Verified target codebase is native React Native / Expo (not responsive web CSS).
2. Large lists use `FlashList` (with `estimatedItemSize`) or `FlatList`, never `ScrollView`.
3. Touch targets satisfy `>= 44x44pt` (iOS) / `>= 48x48dp` (Android) with `accessibilityRole` / `accessibilityLabel`.
4. Animations run via Reanimated worklets with `cancelAnimation` cleanup and `useReducedMotion()` support.
5. `useSafeAreaInsets()` and `useWindowDimensions()` handle cutouts and orientation changes.
