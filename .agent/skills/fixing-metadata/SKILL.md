---
name: fixing-metadata
description: 'Audits and repairs HTML document metadata, Open Graph cards, Twitter/X tags, canonical URLs, and framework metadata exports for accurate link previews and crawlability.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - nextjs-react-expert
  - baseline-ui
  - compact-landing
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  route_or_file: 'string'
  site_origin: 'string'
outputs:
  metadata_patch: 'string'
  verification_status: 'string'
trigger:
  - 'fixing metadata'
  - 'open graph tags'
  - 'twitter card meta'
  - 'canonical url'
  - 'page title description'
---

# Fixing Metadata — Document Head, Open Graph & Canonicals

Ensure every public route renders accurate, non-duplicated `<title>`, description, canonical link, and social-preview tags without broken relative image URLs or framework conflicts.

## Activation Boundaries

- **Activate for:** Fixing missing or truncated `<title>` / `<meta name="description">`, broken Open Graph (`og:image`, `og:url`) and Twitter/X cards, duplicate canonicals, `robots` directives (`noindex` on staging/private routes), or Next.js/Remix/Vite head configurations.
- **DO NOT activate for:** Deep content strategy for AI answer engines (`geo-fundamentals`), application security headers/CSP (`frontend-security-expert`), or authenticated internal dashboards that should stay `noindex`.

## Technical Rules

### 1. Core Document Head Standards

- **Title**: Aim for ~50–60 characters (`<Page Title> | <Brand>`) using a layout template (`title: { template: '%s | Brand', default: 'Brand' }` in Next.js App Router) so nested pages never duplicate or drop the brand name.
- **Meta Description**: Concise, accurate summary (~120–155 characters) grounded in real page content—avoid keyword stuffing.
- **Language & Viewport**: Verify `<html lang="...">` and `<meta name="viewport" content="width=device-width, initial-scale=1" />` (never disable zoom with `user-scalable=no`).

### 2. Canonical & Absolute Social URLs

- Set an explicit `metadataBase` (Next.js) or absolute `https://` origin for `og:image`, `og:url`, and `<link rel="canonical">`. Social crawlers frequently reject relative `/og.png` paths.
- Specify `og:image:width` (e.g. `1200`), `og:image:height` (e.g. `630`), and `og:image:alt` describing the preview graphic.
- Verify the referenced image file actually exists in `public/` or the static route handler before committing the URL.

### 3. Framework-Specific Hygiene (Next.js App Router Example)

```ts
import type { Metadata } from 'next';

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? 'https://example.com'),
  title: {
    default: 'Acme Status & Telemetry',
    template: '%s | Acme',
  },
  description: 'Live service health, incident timelines, and API latency metrics.',
  alternates: {
    canonical: '/',
  },
  openGraph: {
    type: 'website',
    siteName: 'Acme',
    title: 'Acme Status & Telemetry',
    description: 'Live service health, incident timelines, and API latency metrics.',
    url: '/',
    images: [{ url: '/og-default.png', width: 1200, height: 630, alt: 'Acme Telemetry Overview' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Acme Status & Telemetry',
    description: 'Live service health, incident timelines, and API latency metrics.',
    images: ['/og-default.png'],
  },
};
```

- For dynamic routes (`generateMetadata`), validate params, handle 404 (`notFound()`) cleanly without throwing unhandled exceptions, and escape/sanitize dynamic text in SVG/OG image generators.
- Prevent indexing of authenticated/admin/preview routes via `robots: { index: false, follow: false }` or `X-Robots-Tag: noindex`.

## Failure Handling & Honest Fallbacks

- **Missing `NEXT_PUBLIC_SITE_URL` / origin env var:** Never crash builds on `new URL(undefined)`. Use a safe fallback or check environment configuration and warn clearly.
- **Referenced `og:image` file missing on disk:** Flag the missing asset explicitly rather than inventing placeholder URLs (`https://example.com/fake.jpg` in production code).
- **No live HTTP/crawler test available:** Verify compiled HTML `<head>` or Next.js build output locally; mark external social-card unfurl checks as `STATUS: UNVERIFIED_EXTERNAL_CRAWLER`.

## Verification Checklist

- Zero duplicate `<title>`, `<meta name="description">`, or `<link rel="canonical">` tags per rendered route.
- Every `og:image` / `twitter:image` resolves to an existing asset or valid dynamic route with `1200×630` sizing.
- Private/auth/admin routes explicitly block search indexing where intended.
- Build and typecheck pass cleanly via `.agent/scripts/lint_runner.js` or repo build scripts.
