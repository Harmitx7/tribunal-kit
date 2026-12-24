---
name: tribunal-mobile
description: 'Native iOS, Android, React Native, Expo, and SwiftUI Tribunal code audit ONLY: runs logic, security, mobile, and type-safety checks on native mobile code. Do NOT activate for responsive mobile web, browser CSS viewports, or web-only components.'
version: 1.0.0
last-updated: 2026-12-21
required-skills:
  - building-native-ui
  - mobile-design
  - swiftui-expert
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/security_scan.js
trigger:
  - 'tribunal-mobile'
  - 'audit-react-native'
  - 'audit-expo'
  - 'audit-swiftui'
---

# /tribunal-mobile — Native Mobile Code Audit

$ARGUMENTS

Dedicated multi-reviewer audit for **native mobile codebases** (React Native, Expo, iOS SwiftUI, Android native/Kotlin bridges). Never run this gate on responsive web CSS or browser SPAs.

## Mandatory Pre-Flight Context Inspection

Before auditing native mobile code, inspect these 5 artifacts:

1. **Native Manifests (`app.json`, `app.config.*`, `package.json`, `Info.plist`, `AndroidManifest.xml`, `Package.swift`)**: Verify Expo SDK / RN / Swift deployment targets, installed libraries (`react-native-reanimated`, `@shopify/flash-list`, `expo-router`), and hardware permissions.
2. **Runtime Boundary Check**: Confirm the target files are genuinely native mobile (`react-native`, `expo`, `SwiftUI`); abort and reroute responsive web CSS/HTML diffs to `/tribunal-frontend`.
3. **Ergonomics & Thread Invariants**: Consult `references/domains/mobile/mobile-ergonomics-hig.md` and `references/domains/mobile/expo-router-v4-navigation.md` for touch floors (`44pt`/`48dp`), safe areas, Dynamic Type, and UI-thread motion.
4. **Security & Deep-Link Boundaries**: Inspect storage (`expo-secure-store` / Keychain vs plain `AsyncStorage`), network transport (no cleartext HTTP), and incoming URL/param validation.
5. **Supporting Skills**: Cross-check platform specifics against `building-native-ui`, `mobile-design`, `expo-router-v4`, and `swiftui-expert`.

## Activation & Routing Boundary

| Activate `/tribunal-mobile` when... | Reroute elsewhere when... |
| :--- | :--- |
| React Native / Expo components & worklets | Responsive mobile web CSS (`320px–768px`) -> `/tribunal-frontend` or `ui-responsive-engineer` |
| Expo Router v4 native navigation & deep links | Next.js / React Router web apps -> `/tribunal-frontend` |
| `FlashList` / `FlatList` / Reanimated gestures | Backend API / database routes -> `/tribunal-backend` |
| Native SwiftUI / iOS / Android bridge code | On-device ML model runtimes -> `edge-ai-mobile` |

## 5 Active Reviewers

1. **`precedence-reviewer`:** Checks T1–T7 precedence (safety & native accessibility override creative defaults) and local repo conventions.
2. **`logic-reviewer`:** Flags `runOnJS` inside per-frame `onUpdate` instead of `onEnd`, missing `'worklet'` directives on Reanimated helpers, `FlatList`/`FlashList` nested inside `ScrollView` (kills virtualization), and `useSharedValue` vs `useState` thread misuse.
3. **`security-auditor`:** Blocks secrets/tokens/PII in unencrypted `AsyncStorage`, hardcoded API keys (must stay in environment/EAS Secrets), cleartext `http://` traffic, and unvalidated deep-link parameters (`useLocalSearchParams`).
4. **`mobile-reviewer`:** Flags JS-thread `setState` in gesture updates, `FlatList` on huge feeds without `FlashList` (`estimatedItemSize`), hardcoded top/bottom pixels instead of `useSafeAreaInsets()`, dynamic `Platform.OS` expressions mis-cached inside `StyleSheet.create`, missing `AppState` / animation cleanup (`cancelAnimation`, `subscription.remove()`), uncached `react-native` `Image` vs `expo-image`, and missing `useReducedMotion` / `44pt–48dp` targets.
5. **`type-safety-reviewer`:** Flags `any` props, untyped Expo Router route params, untyped gesture handler events, and unchecked native module bridges.

## Common Native Mobile Hallucination Traps

```tsx
// TRAP 1: Missing 'worklet' crashes Reanimated helper on UI thread
const clampWorklet = (val: number, min: number, max: number): number => {
  'worklet';
  return Math.min(Math.max(val, min), max);
};

// TRAP 2: Removed named navigate() export in Expo Router v4
import { router } from 'expo-router';
router.push('/products/123');

// TRAP 3: Dynamic platform styles via Platform.select or runtime styles
const boxStyle = Platform.select({ ios: { paddingTop: 20 }, android: { paddingTop: 0 } });
```

## Verdict Rules & Truthful Reporting

- `REJECTED`: Any T1/T2 safety, security, or crash-risk violation (`[OBSERVED]` with exact `file:line`).
- `WARNING`: Non-blocking ergonomics, caching, or optimization findings.
- `APPROVED`: Zero blocking findings across inspected files, with explicit scope & `UNVERIFIED_NO_SIMULATOR` disclosures when device/simulator execution was unavailable.

## Capability-Aware Fallbacks & Verification-Before-Completion

- **No device/simulator / no Xcode:** Run `.agent/scripts/lint_runner.js`, `.agent/scripts/security_scan.js`, and TypeScript typechecking (`tsc --noEmit`); never claim runtime FPS, haptic behavior, or SwiftUI compilation passed without command output.
- **Usage:** `/tribunal-mobile <target component, route, or screen diff>` — fix rejected items and re-run before Human Gate sign-off.
