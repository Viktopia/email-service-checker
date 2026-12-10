# Email Service Checker

![logo](https://github.com/viktopia/email-service-checker/blob/master/public/logo.webp?raw=true)

A static web tool that identifies which provider, security gateway, or
forwarder handles a domain's email — derived from public MX records via
DNS over HTTPS — and checks how securely that email is configured. Live at
<https://emailservicechecker.com>.

## What's detected

| Category    | Examples                                                                  |
| ----------- | ------------------------------------------------------------------------- |
| Mailbox     | Google Workspace, Microsoft 365, Zoho, Fastmail, Proton, Migadu, OVH…     |
| Consumer    | Yahoo, AOL, iCloud, GMX, Yandex, QQ, NetEase 163, Mail.ru, Comcast…       |
| Gateway     | Proofpoint, Mimecast, Cisco Secure Email, Barracuda, Forcepoint, Sophos…  |
| Forwarder   | Cloudflare Email Routing, SimpleLogin, addy.io, ForwardEmail.net, Pobox…  |
| Inbound API | Amazon SES, Postmark, Mailgun, SendGrid, Mailchimp Transactional…         |

Plus three datasets, committed under `data/`:

- `willwhite/freemail` — 4 459 free consumer mailbox domains.
- `disposable-email-domains/disposable-email-domains` — 8 183 disposable /
  throwaway mailbox providers.
- `data/alias-domains.txt` — 18 alias / forwarding domains, hand-curated.

## Email security checks

Everything runs in the browser: the site is static, so there is no server to
check from. Each checker is a pure function over an injected DNS resolver
(`src/dns.ts`), which is how the tests run them against a fake zone.

| Page                       | Checks                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------ |
| `/mx-lookup/`              | Every MX host resolves; no IP literals, CNAMEs, private addresses or duplicates; null MX; IPv6    |
| `/tools/spf-checker/`      | One record, syntax, 10 DNS lookups and 2 void lookups across the include tree, `all`, `ptr`, loops, duplicate includes |
| `/tools/dmarc-checker/`    | RFC 9989: DNS tree walk discovery, obsolete `pct`/`rf`/`ri`, `t=`, `sp=`/`np=`, report authorisation |
| `/tools/mta-sts-checker/`  | `_mta-sts` record, policy host over HTTPS, policy file, mode, `max_age`, MX coverage             |
| `/tools/tls-rpt-checker/`  | `_smtp._tls` record and its `mailto:`/`https:` destinations                                      |
| `/tools/dane-checker/`     | DNSSEC (from the resolvers' AD bit, or SERVFAIL), TLSA at `_25._tcp.<mx>`, usages, coverage      |
| `/tools/bimi-checker/`     | `default._bimi` record and the DMARC enforcement BIMI requires                                   |
| `/tools/dkim-checker/`     | Key by selector, or common selectors tried; RSA length, Ed25519, revoked, `t=y`, SHA-1, wildcards |
| `/tools/dns-checker/`      | Nameserver count, resolution, public addresses, /24 spread, SOA timers, DNSSEC                   |
| `/tools/email-security-report/` | Every check above at once, one verdict per standard, no aggregate score                     |

Some things are not visible from a web page, and are reported as **Not
verifiable** rather than passed, so a report never reads as all-clear on the
strength of the parts it could see:

- DKIM keys sit under selectors that cannot be listed from DNS.
- MTA-STS policy files and BIMI certificates are usually served without CORS
  headers. The MTA-STS checker still makes an opaque request, which tells it
  whether the host answers over HTTPS with a trusted certificate.
- Matching a TLSA record against a certificate needs an SMTP connection.
- Per-nameserver checks (authoritative answers, SOA serial agreement, zone
  transfers) need queries to each server, and DoH only reaches resolvers.

The checkers are a dynamic import in `src/main.ts`, split into their own
chunk, so the homepage and provider pages never download them.

Guides live in `scripts/guides.ts` and the tool pages' copy and FAQs in
`scripts/tools.ts`; both are rendered at build time.

## Stack

- **Bun** — package manager, bundler, test runner, dev server.
- **TypeScript** in strict mode (`tsc --noEmit` runs in CI).
- **Tailwind CSS v4** — tokens in an `@theme` block in `src/styles.css`,
  components in `@layer components`, animation in CSS. Light and dark
  schemes (Catppuccin Latte and Mocha). Bricolage Grotesque, Onest and
  JetBrains Mono are self-hosted via `@fontsource-variable` packages and
  copied into `dist/fonts/` at build time. No CDN font traffic.
- **Biome** for lint and formatting.
- **DNS over HTTPS** via `dns.google`, falling back to Cloudflare, for every
  lookup.
- **GitHub Pages** for hosting, deployed by `.github/workflows/deploy.yml`.

## Develop

```sh
bun install
bun run dev        # builds + serves dist/ at http://localhost:3000
```

The full set of checks, in the order CI runs them:

```sh
bun lint           # Biome
bun run typecheck  # tsc --noEmit
bun test           # unit tests over the pure functions
bun run build      # writes dist/
bun run verify     # checks over the generated output
```

`bun run verify` covers what unit tests cannot: that every committed domain
is reachable in the shard the runtime will actually request, that no page
lost its JSON-LD or shipped an unsubstituted `{{PLACEHOLDER}}`, that every
sitemap URL has a page behind it, and that the domain lists have not crept
back into the bundle.

### Cross-checking against dig

```sh
bun run crosscheck   # needs dig and openssl; about a minute
```

Unit tests run the checkers against a fake zone, which proves the logic
but not that it reads real DNS correctly. `crosscheck` runs every checker
against ~250 real domains (`scripts/crosscheck/domains.txt`) and writes
what each one read and counted: MX hosts and their addresses, SPF records
with DNS and void lookup counts, the DMARC record found by the tree walk,
DKIM keys and their lengths, the MTA-STS, TLS-RPT and BIMI records,
DNSSEC flags and TLSA records, nameservers and SOA. `oracle.py` then
recomputes all of it independently, from `dig`, an RFC reimplementation of
the counting rules, `openssl` and Python's `ipaddress`, and diffs the two.

It is a dev tool, not part of CI: live DNS changes underneath it. Run it
after changing a checker. It exits non-zero on any difference and writes
them to `.crosscheck/diffs.json`.

### Colour tokens

`src/styles.css` has two layers, and the distinction matters:

- The **palette** is Catppuccin as published — Latte, with Mocha overriding
  it under `prefers-color-scheme: dark`. It is a palette, not a set of
  decisions.
- The **semantic tokens** (`--color-ink`, `--color-ink-muted`,
  `--color-page`, `--color-card`, `--color-field`, `--color-hairline`,
  `--color-accent`, `--color-accent-text`, `--color-accent-ink`) name what a
  colour is *for*. Components and markup use these, never the palette.

Two things depend on that discipline. Catppuccin's `overlay-*` and
`subtext-0` are chrome colours, and using them for text put nine styles
below WCAG AA (`subtext-0` measures 4.22:1, `overlay-1` 2.73:1, against a
4.5:1 requirement) — routing text through `--color-ink*` fixes them
together rather than one call site at a time. And surfaces used to be
computed by mixing toward a literal `white`, which cannot invert; naming
them means the dark scheme is a remap of these tokens and nothing else.

Note `--color-accent` versus `--color-accent-text`: Latte blue is fine as a
button fill but measures 4.34:1 as link text, so the two roles are separate
tokens. `tests/tokens.test.ts` enforces all of this — no palette-chrome text
utilities in markup, no hardcoded hex outside the token block, no surface
mixed toward `white`.

### The consumer datasets

`data/free-domains.txt` and `data/disposable-domains.txt` are **committed**,
so a build needs no network access and is reproducible. `bun run datasets`
refreshes them from upstream; commit the result.

`data/alias-domains.txt` is the odd one out: it is **hand-curated and never
fetched**. There is no maintained public catalogue of alias domains the way
there is for disposable ones, and the set is small enough to keep by hand.
`DATASET_SOURCES` has no entry for it, which is what keeps `bun run datasets`
from touching it.

An alias domain is one an alias service hands addresses out **on** — `duck.com`,
`mozmail.com`, `privaterelay.appleid.com` — so that mail forwards to a real
mailbox the owner keeps private. That is worth separating from the other two:
an alias is not a throwaway that stops existing, and it is not an account
someone logs into. Domains that route mail for a *customer's own* domain
(ImprovMX, Cloudflare Email Routing) are a different thing again, and are
already matched by MX under the `forwarder` category in `src/providers.ts`.

The corporate domains of forwarding companies are deliberately excluded: both
`33mail.com` and `improvmx.com` point their apex MX at Google Workspace,
because that is where the company's own staff mail goes. Listing them would
tell someone their perfectly ordinary mailbox was an alias.

They used to be fetched during every deploy, which meant a blip at
`raw.githubusercontent.com` could break the deploy of an unrelated change,
and upstream edits reached production unreviewed. A scheduled workflow
(`.github/workflows/refresh-datasets.yml`) now runs the refresh weekly and
opens a PR, so an upstream change arrives as a reviewable diff.

At build time the lists are split into 256 JSON shards under
`dist/data/consumer/`, and the browser fetches only the shard the queried
domain hashes into — about 800 bytes, in parallel with the DNS lookup.
Inlining them cost 203 kB of a 224 kB `main.js`; the provider lookup now
loads about 28 kB.
`src/consumer-shards.ts` holds the hash, imported by both the build and the
runtime so the two cannot disagree about it.

## Provider profiles

Each provider gets a page at `/provider/<slug>/`. On its own that page only
has the provider's name, category and MX patterns, which is too thin for
search engines to index. A profile in `data/provider-profiles/<slug>.json`
adds a summary, key facts, the MX records, SPF and DKIM setup, notes, an FAQ
(also emitted as FAQPage JSON-LD) and the sources behind it. The build reads
these files; they never reach the browser bundle.

- Write only facts you can source, and list every source URL in `sources`.
  Confirm MX hosts and SPF includes against live DNS before committing.
- The summary must be specific to the provider. A test fails if two
  profiles share a summary paragraph.
- `{ "slug": "<slug>", "noindex": true }` marks a page `noindex` and keeps it
  out of the sitemap. Use it for services with too little to say.
- `bun run verify` fails if any provider page has fewer than two internal
  links pointing at it.

## House ads

Every page carries one ad slot, at the end of the main column, promoting
other Viktopia Studio products (sbomify and Notipus). There is no ad server
or third-party script: `scripts/ads.ts` holds the creatives, and the build
renders them as HTML, CSS and inline SVG straight into each page. That adds
about 1.2 kB gzipped per page and no extra requests.

- **Rotation.** Round robin per visitor. A page ships with one creative,
  picked by hashing its path so crawlers and no-JS visitors see a spread
  across pages. The others sit in an inert `<template>`. A few bytes of
  inline script swap in the next creative before first paint, keeping the
  visitor's position in `localStorage`. The slot has a fixed minimum height,
  so a swap never shifts the layout.
- **Disclosure.** The slot is an `<aside aria-label="Advertisement">` with a
  visible "Ad" label saying who it is from. Every link is
  `rel="sponsored"`, and each page's JSON-LD graph gets a `WPAdBlock` node
  pointing at `#house-ad` with Viktopia Studio as the sponsor. The slot is
  also `data-nosnippet`, so ad copy never becomes a page's search snippet.
- **Tracking.** Links carry `utm_source=emailservicechecker.com`,
  `utm_medium=display`, `utm_campaign=esc-house-ads` and
  `utm_content=<creative id>`. On this site, `src/ads.ts` sends GA4's
  `view_promotion` (once the ad is half on screen) and `select_promotion`
  (on click), with the creative and the page.

To add a creative, append it to `CREATIVES`, keeping products alternating
and the copy about as long as the others (`tests/ads.test.ts` checks both).
A new product also needs a `--color-ad-<key>` token in `src/styles.css` and
an `.ad-<key>` rule. `bun run verify` fails if any page's ad loses its label,
`rel="sponsored"`, UTM tags or `WPAdBlock`.

## Deploy

Push to `master`. The workflow installs Bun, lints, type-checks, tests,
builds, verifies the output, and uploads `dist/` to GitHub Pages.

It checks out with `fetch-depth: 0` because the sitemap's `<lastmod>` comes
from each page's last commit date. A shallow clone falls back to the build
date, which is the meaningless signal this replaced.

## Project layout

```
.
├── src/
│   ├── main.ts              – entry, wires form → lookup or checker → render
│   ├── dns.ts               – DoH resolver with fallback, TXT parsing
│   ├── lookup.ts            – MX lookup
│   ├── checkers.ts          – lazily loaded registry of the checkers below
│   ├── spf.ts, dmarc.ts, dkim.ts, mta-sts.ts, tls-rpt.ts, dane.ts, bimi.ts,
│   │   mx-health.ts, dns-health.ts
│   ├── email-report.ts      – runs every checker for the full report
│   ├── ads.ts               – GA4 impression/click events for the house ad
│   ├── checks.ts            – the Check result shape shared by every checker
│   ├── render-checks.ts     – DOM rendering of checker reports
│   ├── identify.ts          – provider matcher + consumer-domain check
│   ├── render.ts            – DOM rendering of the report
│   ├── providers.ts         – curated MX → provider mapping (163)
│   ├── consumer-shards.ts   – shard hash, shared by build and runtime
│   ├── datasets.ts          – dataset sources, paths and normalisation
│   ├── types.ts
│   └── styles.css           – Tailwind v4 entry: @theme tokens + components
├── data/                    – committed domain lists (see above)
├── scripts/
│   ├── build.ts             – bundles TS, emits pages, shards, sitemap
│   ├── tools.ts             – copy and FAQs for the /tools/ pages
│   ├── guides.ts            – the /guides/ articles
│   ├── ads.ts               – house ad creatives, rotation and JSON-LD
│   ├── crosscheck/          – checker facts vs dig, on real domains
│   ├── refresh-datasets.ts  – refreshes data/ from upstream
│   ├── verify-build.ts      – checks over dist/
│   └── discover-providers.ts – dev helper for finding new providers
├── tests/                   – bun test
├── public/                  – static assets (logo, CNAME)
├── index.html               – template for every generated page
└── .github/workflows/
    ├── deploy.yml
    └── refresh-datasets.yml
```

## Contributing

Open an issue or PR — especially to suggest new providers or fix
mis-classifications. Each provider is one entry in `src/providers.ts`.

## License

MIT — see [LICENSE](LICENSE).
