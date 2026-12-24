---
name: swiftui-expert
description: 'Native Apple platform SwiftUI engineering ONLY (iOS 17+, macOS, visionOS, Swift 5.9+): @Observable state flow, NavigationStack/NavigationSplitView, Identifiable ForEach, LazyVStack thresholds, modifier order, Dynamic Type, and VoiceOver HIG. Do NOT activate for web CSS, React, or Android.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - mobile-design
  - apple-design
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
  - 'swiftui'
  - 'swiftui-ios'
  - 'observable-swift'
  - 'apple-native-ui'
---

# SwiftUI Expert — Native Apple Platforms Architecture

Architect declarative, accessible, high-frame-rate native Apple UI in SwiftUI (`references/domains/mobile/mobile-ergonomics-hig.md`).

## Scope & Strict Non-Activation

- **Activate ONLY when:** Writing, reviewing, or refactoring **Swift / SwiftUI** code (`*.swift`, `Package.swift`, `*.xcodeproj`) for iOS, iPadOS, macOS, watchOS, or visionOS.
- **DO NOT activate when:** Building React Native/Expo (`building-native-ui`), responsive mobile web CSS (`ui-responsive-engineer`), or React web apps inspired by Apple aesthetics (`apple-design`).

## Precedence (T1–T7)

**T1** Swift concurrency & data safety (`@MainActor` UI updates, zero side-effects inside `body`) > **T2** Apple Accessibility & HIG (VoiceOver labels/hints/traits, Dynamic Type scaling without `.lineLimit(1)` truncation on interactive text, `>= 44x44pt` hit areas, `@Environment(\.accessibilityReduceMotion)`, contrast) > **T3** App brand assets & Asset Catalog semantic colors > **T4** Native platform navigation & multi-window ergonomics > **T5** SwiftUI native controls & styles > **T6** Motion polish > **T7** Generic defaults.

## 1. Modern Observation & Data Flow (iOS 17+ / Swift 5.9+)

Prefer `@Observable` (`import Observation`) over legacy `ObservableObject` / `@StateObject` / `@Published` on iOS 17+ targets (check deployment target in Xcode/Package manifest first!).

| Wrapper | Ownership & Mutation Rule |
| :--- | :--- |
| `@State` | View **owns** the value type or `@Observable` instance (`@State private var model = ProfileModel()`). |
| `@Binding` | View reads and mutates a value **owned** by an ancestor. |
| `@Environment` | View reads shared dependencies/environment values injected higher in the tree. |
| `@Bindable` | Creates `$binding` projections from an `@Observable` object passed via parameter or `@Environment`. |

- **Never put heavy synchronous work, network calls, or side-effects inside `var body: some View`**—`body` runs on every state invalidation. Use `.task { ... }` (auto-cancels on disappear) or `.onChange(of:)`.

## 2. Navigation, Lists & Identity

- **Modern navigation:** Use `NavigationStack` or `NavigationSplitView` with value-based `.navigationDestination(for:)`—never deprecated `NavigationView`.
- **Stable identity:** Always conform list models to `Identifiable` (`ForEach(items) { ... }`). Never iterate `ForEach(0..<items.count, id: \.self)` over mutable collections (breaks diffing, animations, and state retention).
- **Container choice:** Use plain `VStack` / `HStack` for small static groups (`< ~20` items, instant layout), `LazyVStack` / `LazyHStack` inside `ScrollView` for large custom feeds, and `List` when standard row recycling, swipe actions, and edit mode are needed.

## 3. Modifier Ordering & Extraction

Modifiers wrap sequentially from inside out:
- `.padding()` **before** `.background(Color.accentColor)` colors the padded box.
- `.background(Color.accentColor)` **before** `.padding()` adds invisible outer margin around a tight colored box.
- Keep views small and composable via extracted `View` structs (preferred when subviews own state or benefit from diff isolation) or focused `private var` computed subviews.

## 4. Apple Accessibility & Reduced Motion

- Attach `.accessibilityLabel(...)` / `.accessibilityHint(...)` on icon-only buttons, ensure `.contentShape(Rectangle())` + min `44x44pt` frame on custom tap areas, and respect `@Environment(\.accessibilityReduceMotion) var reduceMotion` (cross-fade or instant swap instead of spring displacement when `true`).
- Support **Dynamic Type** by preferring semantic `.font(.body)`, `.font(.headline)` over fixed `.font(.system(size: 14))` and using `ViewThatFits` or vertical reflow when large accessibility sizes (`accessibilityExtraExtraLarge`) need room.

## Capability-Aware Fallbacks & Failure Handling

- **Pre-iOS 17 deployment target:** Check project minimum OS version; if `< iOS 17`, use `@StateObject` / `@ObservedObject` / `ObservableObject` rather than emitting uncompilable `@Observable` macros.
- **Windows / Linux without Xcode (`swiftc` / `xcodebuild` absent):** Perform static SwiftUI inspection, flag any deployment-target or API assumptions, and report compilation/SwiftUI preview rendering as `UNVERIFIED_NO_XCODE` instead of claiming build pass.

## Verification Criteria

1. Verified codebase uses Swift / SwiftUI (zero activation on web CSS or JS).
2. `body` contains zero network/heavy computation; navigation uses `NavigationStack` / `NavigationSplitView`.
3. `ForEach` binds stable `Identifiable` IDs; modifier order matches intended padding/background/clipping geometry.
4. `44x44pt` tap targets, Dynamic Type semantic fonts, VoiceOver labels, and `accessibilityReduceMotion` checks are present.
5. Build/preview status reported truthfully (`xcodebuild` output or `UNVERIFIED_NO_XCODE`).
