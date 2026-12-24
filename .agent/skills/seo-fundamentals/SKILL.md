---
name: seo-fundamentals
description: Implement technical SEO foundations—semantic HTML outlines, canonical/Open Graph metadata, safe JSON-LD structured data, robots.txt, and XML sitemaps—for public indexable web pages.
version: 1.0.0
last-updated: 2026-12-21
skills:
  - fixing-metadata
  - web-quality-audit
  - nextjs-react-expert
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'technical seo'
  - 'structured data'
  - 'json-ld'
  - 'sitemap.xml'
  - 'robots.txt'
  - 'canonical url'
  - 'open graph metadata'
---

# SEO Fundamentals — Technical Discoverability

Covers crawlability, document semantics, metadata APIs, and structured data for public-facing web pages intended for search indexing.

## Activation Boundaries

- **Activate when:** Building or auditing public marketing pages, blogs, docs, product catalogs, sitemaps, `robots.txt`, canonical tags, Open Graph/Twitter cards, or `Schema.org` JSON-LD.
- **Do not activate when:** Working on authenticated internal dashboards, admin panels, private SaaS views (which should typically emit `noindex`), backend APIs, or CLI tools. For AI-answer/citation optimization specifically, pair with `geo-fundamentals`.

## Mandatory Pre-Flight Context Inspection

1. **Framework & routing model**: Detect whether the repo uses Next.js App Router (`generateMetadata` / `metadata` export), Pages Router, Astro, SvelteKit, Nuxt, or static HTML. Never emit legacy `next/head` in App Router.
2. **Public vs. private route inventory**: Separate indexable pages from auth-gated, search-result, or duplicate filter URLs before generating sitemaps or `robots.txt`.
3. **Production base URL**: Verify the configured canonical origin (`metadataBase`, env var, or site config) instead of hardcoding placeholder domains.
4. **Rendering strategy**: Confirm indexable content renders via SSR, SSG, or prerendered HTML rather than empty CSR shells.

## Core Technical Rules

### 1. Metadata API & Canonical Hygiene

Emit a unique `<title>` (concise, descriptive) and `<meta name="description">` (~120–160 characters, specific to page content) per route. In Next.js 15+ App Router, remember `params` and `searchParams` are async Promises and must be awaited:

```typescript
import type { Metadata } from 'next';

interface PostPageProps {
  params: Promise<{ slug: string }>;
}

export async function generateMetadata({ params }: PostPageProps): Promise<Metadata> {
  const { slug } = await params;
  const post = await fetchPost(slug); // VERIFY: match project data loader signature

  return {
    title: post.title,
    description: post.excerpt.slice(0, 160),
    alternates: {
      canonical: `/blog/${slug}`,
    },
    openGraph: {
      title: post.title,
      description: post.excerpt.slice(0, 160),
      type: 'article',
      url: `/blog/${slug}`,
      images: post.coverImageUrl
        ? [{ url: post.coverImageUrl, width: 1200, height: 630, alt: post.title }]
        : undefined,
    },
    twitter: {
      card: 'summary_large_image',
    },
  };
}
```

Ensure `metadataBase` is configured in the root layout so relative canonical and OG URLs resolve to the exact production origin.

### 2. Semantic Outline & Heading Order

- One primary `<h1>` describing the page's core subject.
- Strict descending levels (`<h2>` -> `<h3>` -> `<h4>`); control font size with CSS classes, never skipped heading tags.
- Use `<header>`, `<nav>`, `<main>`, `<article>`, `<section>`, `<aside>`, and `<footer>` landmarks so crawlers and assistive tech parse identical structure.
- Provide descriptive `alt` text for meaningful images and `alt=""` for decorative ones; prefer crawlable `<a href="...">` links over `onClick` router pushes.

### 3. XSS-Safe JSON-LD Structured Data

Serialize `Schema.org` graphs carefully and escape `<` as `\u003c` so user-supplied strings cannot close the `<script>` tag and trigger XSS:

```typescript
const safeJsonLd = JSON.stringify(schemaObject).replace(/</g, '\\u003c');
```

Validate required schema fields against the real entity (`Product`, `Article`, `BreadcrumbList`, `FAQPage`) and never invent fake ratings, review counts, or prices.

### 4. Robots, Sitemaps & Crawl Budget

- Use `robots.txt` to guide crawlers and reference the absolute `Sitemap:` URL. Do **not** rely on `robots.txt` `Disallow` to hide sensitive/private URLs or remove already-indexed pages — use auth and `noindex` headers/meta tags.
- Keep `sitemap.xml` limited to canonical `200 OK`, indexable URLs with accurate `lastmod` timestamps (never fake `new Date()` on every build if content didn't change).
- Canonicalize faceted/paginated filter permutations so crawlers do not index thin duplicate URLs.

## Edge Cases & Failure Handling

| Issue | Risk | Fix |
| :--- | :--- | :--- |
| Unescaped `<` in JSON-LD | Stored/reflected XSS inside `<script>` tag | Replace `<` with `\u003c` after `JSON.stringify` |
| Staging environment indexed | Duplicate production content in search | Emit `X-Robots-Tag: noindex, nofollow` when env is not production |
| Broken canonical or 404 in sitemap | Wasted crawl budget, de-indexing | Derive sitemap entries from active published records only |
| Missing `await params` in Next.js 15+ | Runtime/type failure in `generateMetadata` | Type `params` as `Promise<...>` and `await` before reading |
| CSR-only empty shell | Crawlers miss body content and metadata | Use SSR/SSG/ISR for public indexable routes |

## Capability-Aware Fallbacks

- **No browser/Lighthouse available**: Inspect built HTML / framework output directly (`view-source`/SSR output check, XML parse check, JSON-LD parse check, or `python .agent/skills/seo-fundamentals/scripts/seo_checker.py <target_path>`) and mark live CWV/rich-result rendering as `[UNVERIFIED]`.
- **No external Schema validator**: Verify JSON-LD syntax and required properties locally via `JSON.parse` / unit test; do not claim Google Rich Results eligibility without running an official validator.

## Verification-Before-Completion

1. Build or SSR test confirms unique `<title>`, meta description, canonical link, and valid `<h1>` hierarchy on every modified public route.
2. JSON-LD parses cleanly with `JSON.parse` and escapes `<` characters.
3. `robots.txt` and `sitemap.xml` exclude auth-only, error, and non-canonical URLs.
4. Distinguish static code inspection (`[OBSERVED]` in source) from live crawl/rich-result verification (`[UNVERIFIED]` if not executed).
