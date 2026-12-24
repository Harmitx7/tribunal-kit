---
name: sounds-on-the-web
description: 'Designs opt-in, user-gesture-gated Web Audio API UI sound feedback with zero autoplay, persistent mute controls, clean oscillator/gain ramp envelopes, node teardown, and reduced-sensory fallbacks.'
version: 1.0.0
last-updated: 2026-12-21
trigger:
  - 'web audio'
  - 'AudioContext'
  - 'ui sound'
  - 'sound feedback'
  - 'sounds on the web'
---

# Web Audio UI Sound Feedback

Procedural, lightweight Web Audio API patterns for subtle, optional interface sound effects (clicks, toggles, confirmations, errors) without external asset bloat or intrusive autoplay.

## Scope & Activation Boundaries

- **Activate when:** The user explicitly requests subtle UI sound feedback, procedural sound synthesis, audio cues for accessibility/focus confirmation, or Web Audio API lifecycle hardening.
- **Do NOT activate when:** Building standard visual-only UI micro-interactions, OR when asked to autoplay unmuted audio on page load, route entry, hover, or scroll. **Never autoplay unmuted audio.**

## Hard Browser & Consent Rules

1. **User-gesture gate:** Create or resume `AudioContext` strictly inside an explicit user activation handler (`click`, `keydown`, `pointerdown`). Browsers suspend contexts created before gesture and reject autoplay calls.
2. **Default-safe & persistent mute:** For general web apps/dashboards, default sound feedback to **off (muted)** or clearly labeled opt-in with a visible mute toggle persisted in `localStorage` (guarded for private mode).
3. **Never tie audio to hover or scroll:** Play micro-cues only on deliberate actions (toggle, submit, copy, undo, destructive confirm, task complete).
4. **Low headroom & click-free envelopes:** Keep peak gain conservative (`0.05`–`0.12`), start ramp slightly above `0` (e.g. `0.0001`), and ramp smoothly to avoid DC pops/clicks at oscillator start/stop.
5. **Visual parity:** Sound must never be the sole indicator of success, error, or state change (WCAG 1.4.1 / sensory accessibility). Always pair cues with visual text/icon/ARIA feedback.

## Procedural Web Audio Cue Synthesizer

```ts
export type CueKind = 'tick' | 'confirm' | 'error';

class UiSoundEngine {
  private ctx: AudioContext | null = null;
  private enabled = false;

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    try {
      window.localStorage.setItem('ui-sound-enabled', enabled ? '1' : '0');
    } catch {
      // Ignore storage failures in restricted/private contexts.
    }
  }

  public loadPreference(): void {
    try {
      this.enabled = window.localStorage.getItem('ui-sound-enabled') === '1';
    } catch {
      this.enabled = false;
    }
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      this.ctx = new Ctor();
    }
    return this.ctx;
  }

  public async play(kind: CueKind): Promise<void> {
    if (!this.enabled) return; // Call strictly from a user gesture handler.
    const ctx = this.ensureContext();
    if (!ctx) return;

    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return; // Blocked by autoplay policy or hardware state; degrade silently.
      }
    }
    if (ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    const spec =
      kind === 'confirm'
        ? { type: 'triangle' as OscillatorType, f0: 520, f1: 780, dur: 0.09, peak: 0.08 }
        : kind === 'error'
          ? { type: 'sawtooth' as OscillatorType, f0: 210, f1: 140, dur: 0.12, peak: 0.06 }
          : { type: 'sine' as OscillatorType, f0: 640, f1: 240, dur: 0.035, peak: 0.07 };

    osc.type = spec.type;
    osc.frequency.setValueAtTime(spec.f0, now);
    osc.frequency.exponentialRampToValueAtTime(spec.f1, now + spec.dur);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(spec.peak, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + spec.dur);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };

    osc.start(now);
    osc.stop(now + spec.dur + 0.01);
  }

  public async dispose(): Promise<void> {
    if (!this.ctx) return;
    const current = this.ctx;
    this.ctx = null;
    try {
      await current.close();
    } catch {
      // Already closed or interrupted.
    }
  }
}

export const uiSound = new UiSoundEngine();
```

Notice there are no `any` casts, no external MP3 requests for micro-clicks, exponential ramps never touch `0` directly (which throws `RangeError` in Web Audio), and nodes disconnect cleanly in `onended`.

## When to Use Sampled Assets vs Synthesis

- **Synthesize** simple clicks, ticks, pops, and status chimes (<150ms): zero network latency, tiny bundle, dynamic pitch mapping.
- **Load sampled audio** only for branded/organic acoustics (paper flip, soft wood knock) — preload lazily *after* the user enables sound, decode via `ctx.decodeAudioData()`, enforce size caps, and cache the `AudioBuffer`.

## Failure Handling & Capability Fallbacks

- **Missing `AudioContext` / SSR / headless browser:** `ensureContext()` returns `null` and UI actions proceed identically.
- **Autoplay rejection / iOS silent switch:** `await ctx.resume()` is wrapped in `try/catch` and checks `ctx.state === 'running'` before scheduling oscillators.
- **Rapid double-clicks:** Each short cue cleans up its own nodes on `onended`; rate-limit rapid-fire triggers (e.g., ≥`40ms` cooldown) to prevent clipping/distortion.
- **Reduced sensory / motion alignment:** Pair opt-in audio preference with accessible settings (and respect `prefers-reduced-motion` / reduced-sensory cues by keeping feedback calm and optional); never auto-enable sound just because motion is enabled.
- **Tab hidden / unmount:** Close or suspend the `AudioContext` via `dispose()` when unmounting an audio-enabled app shell (and respect browser limits on max concurrent `AudioContext` instances — typically reuse one singleton).

## Verification Checklist

- Zero audio playback occurs on page load, mount effects, hover, or scroll listeners.
- `AudioContext` initializes/resumes strictly from explicit user gestures and catches rejected `resume()` promises.
- Visible mute/enable control exists, defaults safe/opt-in, and persists preference with storage error guards.
- Gain ramps avoid instantaneous jumps and never pass `0` to `exponentialRampToValueAtTime()`.
- Every oscillator/gain node disconnects in `onended`; singleton context supports `dispose()`.
- All audio cues retain full visual/ARIA parity so silent users miss zero state information.
