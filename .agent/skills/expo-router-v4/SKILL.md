---
name: expo-router-v4
description: 'Native Expo Router v4 and React Native New Architecture routing ONLY: typed file-based routes, Stack/Tabs _layout.tsx, deep linking, native haptics, KeyboardAvoidingView, and offline hydration. Do NOT activate for responsive mobile web or Next.js/browser routers.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - building-native-ui
  - mobile-design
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
  - 'expo-router'
  - 'expo-router-v4'
  - 'expo-typed-routes'
  - 'react-native-navigation-expo'
---

# Expo Router v4 — Native File-Based Routing & Shell Architecture

Configure typed native navigation, modal sheets, deep-link validation, native keyboard ergonomics, and offline-resilient screens for Expo SDK 52+ / Expo Router v4 (`references/domains/mobile/expo-router-v4-navigation.md`).

## Scope & Strict Non-Activation

- **Activate ONLY when:** Working in an **Expo / React Native** codebase (`expo`, `expo-router` in `package.json` or `app.json` / `app.config.*`).
- **DO NOT activate when:** Building responsive web apps, Next.js App Router, React Router, TanStack Router, or browser mobile CSS viewports (route web routers to `nextjs-react-expert` / `react-specialist`, and responsive web CSS to `ui-responsive-engineer`).

## Precedence (T1–T7)

**T1** Security & deep-link safety (validate route params, store auth tokens in `expo-secure-store`/Keychain—never `AsyncStorage`) > **T2** Native accessibility (VoiceOver focus order, `>= 44x44pt` / `48x48dp` targets, Reduced Motion) > **T3** App brand & theme tokens > **T4** Navigation state integrity (auth group redirects, back-stack safety, offline fallback) > **T5** Expo Router / New Architecture conventions > **T6** Transition polish > **T7** Generic defaults.

## Core Expo Router v4 Patterns

### 1. Root Shell, Typed Routes & Safe Areas (`app/_layout.tsx`)

- Wrap the root navigator in `GestureHandlerRootView` (when gesture-handler is used) and `SafeAreaProvider`.
- Configure `typedRoutes: true` in `app.json` (`experiments.typedRoutes`) and use `router.push(...)` / `router.replace(...)` / `<Link href="..." asChild>`—**never** import removed/nonexistent `navigate` named exports from `'expo-router'`.
- Protect authenticated stacks cleanly inside route group `_layout.tsx` (`(app)/_layout.tsx` vs `(auth)/_layout.tsx`) without flashing protected content before hydration completes (`expo-splash-screen` `preventAutoHideAsync()` until auth/font readiness).

```tsx
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <StatusBar style="auto" />
      <Stack screenOptions={{ animation: 'slide_from_right' }}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="item/[id]" options={{ title: 'Detail' }} />
        <Stack.Screen name="composer" options={{ presentation: 'formSheet', sheetAllowedDetents: [0.5, 1] }} />
      </Stack>
    </SafeAreaProvider>
  );
}
```

### 2. Deep-Link Validation & Parameter Guards

Incoming universal links / custom schemes (`myapp://user/123`) pass untrusted strings into `useLocalSearchParams()`. Always validate route params (e.g. Zod or explicit string/regex checks) before querying APIs or opening webviews; reject unexpected URL schemes (`javascript:`, `file:`) when handling external redirects.

### 3. Tactile Controls, Keyboard & Media Performance

- **Minimum hitbox + haptics:** Ensure `Pressable` buttons enforce `minHeight: 48, minWidth: 48` (or `hitSlop`), style pressed states without NativeWind guesswork unless `nativewind` is verified in `package.json`, and trigger `expo-haptics` only on meaningful actions (catching unsupported hardware gracefully).
- **Software keyboard safety:** Wrap native forms in `KeyboardAvoidingView` (`behavior={Platform.OS === 'ios' ? 'padding' : 'height'}` with calibrated `keyboardVerticalOffset` for headers) and pair with `ScrollView keyboardShouldPersistTaps="handled"`.
- **Image caching:** Use `expo-image` (`contentFit`, `placeholder={blurhash}`, disk cache) rather than uncached `react-native` `Image` inside scrolling feeds.

## Capability-Aware Fallbacks & Failure Handling

- **Dependency check:** Inspect `package.json` for `expo-router`, `expo-haptics`, `expo-image`, `expo-secure-store`, and `nativewind` before importing any of them. Use `StyleSheet.create` when NativeWind is not installed.
- **Offline / cold hydration:** Guard splash dismissal with a `try/finally` so failed font/storage reads never freeze the app on the splash screen; surface retryable offline states rather than crashing.
- **No simulator:** Run `tsc --noEmit` / `npx expo-doctor` (if available) and lint checks; mark deep-link cold starts, sheet gestures, and keyboard avoidance as `UNVERIFIED_NO_SIMULATOR`.

## Verification Criteria

1. Codebase verified as native Expo / React Native (`expo-router` present).
2. Route params from `useLocalSearchParams()` are validated; sensitive tokens never stored in `AsyncStorage`.
3. `router.push` / `<Link>` follow Expo Router v4 APIs (`SplashScreen.hideAsync` guarded cleanly).
4. Forms use `KeyboardAvoidingView`, images use `expo-image` (when installed), and controls meet `>= 44/48` touch targets.
