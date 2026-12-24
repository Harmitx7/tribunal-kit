---
name: frontend-security-expert
description: 'Hardens browser applications against DOM XSS, unsafe URL schemes in links and AI citations, hydration tampering, CSP gaps, insecure token storage, and postMessage abuse.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - backend-security-expert
  - api-security-auditor
  - vulnerability-scanner
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  target_files: 'array'
  framework: 'string'
outputs:
  security_findings: 'array'
  remediation_diff: 'string'
trigger:
  - 'frontend security'
  - 'xss sanitization'
  - 'csp header'
  - 'unsafe url scheme'
  - 'citation link security'
---

# Frontend Security Expert — Browser Trust Boundaries & Sanitization

Eliminate client-side and SSR/hydration attack surfaces across modern web UIs, including untrusted markdown, AI-generated citation URLs, token persistence, and cross-origin messaging.

## Activation Boundaries

- **Activate for:** Auditing or hardening React, Next.js, Vue, or vanilla DOM code for XSS, `dangerouslySetInnerHTML` / `v-html`, unsafe `href`/`src` URL schemes (`javascript:`, `data:`), Content Security Policy (`CSP`), cookie vs Web Storage token placement, `postMessage` origin checks, iframe sandboxing, and SSR hydration safety.
- **DO NOT activate for:** Pure SQL injection, server-side database RBAC, or infrastructure IAM policies (refer to `references/domains/security/owasp-top-10.md` and backend security skills).

## Critical Browser Threat Vectors

### 1. Unsafe URL Schemes (Including AI Citations & User Links)

React/Vue escape text nodes, **not** dangerous URL protocols inside `<a href>`, `<img src>`, or `<iframe src>`. LLM outputs, RAG citations, and user profiles frequently inject `javascript:`, `vbscript:`, or `data:text/html` URIs.

```ts
const ALLOWED_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);

export function sanitizeSafeHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    return ALLOWED_PROTOCOLS.has(parsed.protocol) ? parsed.toString() : null;
  } catch {
    return null;
  }
}
```

- Reject protocol-relative `//evil.com` when expecting internal paths; reject `data:` and `javascript:` unconditionally for clickable citations.
- When rendering external links with `target="_blank"`, enforce `rel="noopener noreferrer"`.

### 2. HTML / Markdown / SVG Sanitization

- Treat all user text, CMS HTML, and **LLM-generated markdown/HTML** as untrusted input.
- Avoid `dangerouslySetInnerHTML` / `v-html` / `innerHTML` whenever structured React/JSX rendering suffices.
- If HTML rendering is unavoidable, sanitize with an actively maintained sanitizer (such as `DOMPurify` verified in `package.json`) configured to strip `<script>`, `on*` event attributes, `<foreignObject>`, and unsafe `style`/`href` values.
- Never serialize raw unescaped JSON into inline `<script>` hydration tags (`</script><script>alert(1)` injection): escape `<` (`\u003c`), `>`, and `&`, or pass structured props safely.

### 3. Auth Token Storage & Cookie Hardening

- Never store session JWTs, refresh tokens, or API secrets in `localStorage` or `sessionStorage` (any XSS payload reads them immediately).
- Keep session credentials in `HttpOnly`, `Secure`, `SameSite=Lax` (or `Strict`) cookies set by the backend, with CSRF protection on state-changing endpoints.
- Never embed private API keys in `NEXT_PUBLIC_*` / `VITE_*` client-exposed env vars.

### 4. Content Security Policy (CSP), `postMessage` & Iframes

- Configure strict CSP (`default-src 'self'`, nonce-based or hash-based `script-src`, `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'` or explicit allowlist). Avoid `'unsafe-inline'` and `'unsafe-eval'` in production scripts.
- Validate `event.origin` against an exact allowlist inside `window.addEventListener('message', ...)` and never pass `'*'` as `targetOrigin` when sending sensitive data.
- Add `sandbox` (omitting `allow-same-origin` + `allow-scripts` together) on untrusted `<iframe>` embeds and `integrity` (SRI) on third-party CDN scripts.

## Failure Handling & Honest Fallbacks

- **`dompurify` (or `isomorphic-dompurify`) absent from `package.json`:** Do not invent unverified sanitization regexes (`replace(/<script>/gi, '')` is trivially bypassed). Render plain text or safe AST components, or propose installing `dompurify` explicitly.
- **Third-party script breaks under strict CSP:** Document the exact directive needed (domain or nonce/hash) instead of dropping CSP globally.
- **No live browser/header scan available:** Verify source code patterns and static security checks, and state `STATUS: UNVERIFIED_NO_BROWSER` for live response-header verification.

## Verification Checklist

- Zero unsanitized `dangerouslySetInnerHTML`, `innerHTML`, `eval`, or `new Function` sinks.
- Every dynamic `<a href>` (including AI citation links) passes through strict scheme allowlisting (`https:`, `http:`, `mailto:`, or safe relative `/path`).
- Auth tokens live in `HttpOnly` cookies, never `localStorage` or `NEXT_PUBLIC_*` variables.
- Security scan / lint / tests pass cleanly (`references/domains/security/owasp-top-10.md`).
