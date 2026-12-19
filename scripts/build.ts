/**
 * Builds the static site into ./dist/
 *
 *   bun run build          one-shot production build
 *   bun run dev / --serve  serve dist with live reload via Bun's dev server
 *
 * Emits a homepage and one SEO page per Provider at /provider/<slug>/,
 * plus sitemap.xml and robots.txt — all generated from src/providers.ts.
 */

import {
    cpSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type ConsumerShard, SHARD_BASE_PATH, SHARD_COUNT, shardIdFor } from '../src/consumer-shards.ts';
import { DATASET_FILES, type DatasetKind, parseDatasetText, SHARD_KEY } from '../src/datasets.ts';
import { CATEGORY_LABEL, PROVIDERS, providerSlug } from '../src/providers.ts';
import type { Provider } from '../src/types.ts';
import { GUIDES, type Guide, guideUrl } from './guides.ts';
import { PROFILES, type ProviderProfile } from './provider-profiles.ts';
import { type Faq, TOOLS, type ToolPage, toolUrl } from './tools.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const DIST = join(ROOT, 'dist');
const PUBL = join(ROOT, 'public');
const HTML = join(ROOT, 'index.html');
const CSS = join(ROOT, 'src/styles.css');
const NM = join(ROOT, 'node_modules');

const SITE_ORIGIN = 'https://emailservicechecker.com';
const YEAR = String(new Date().getFullYear());
const TODAY = new Date().toISOString().slice(0, 10);

/**
 * Last commit date (YYYY-MM-DD) touching any of `paths`, for <lastmod>.
 *
 * Stamping every URL with the build date told Google that all 162 pages
 * changed on every deploy, including when the only change was unrelated — so
 * the signal was worthless. A page's real lastmod is the last time one of its
 * inputs was committed.
 *
 * Falls back to the build date when git history is unavailable (a tarball
 * export, or a shallow clone that does not reach the relevant commit). CI uses
 * fetch-depth: 0 so the real dates are present there.
 */
function gitLastModified(...paths: string[]): string {
    const git = Bun.spawnSync({
        cmd: ['git', 'log', '-1', '--format=%cs', '--', ...paths],
        cwd: ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
    });
    const date = git.stdout.toString().trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : TODAY;
}

const FONT_FILES = [
    '@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-standard-normal.woff2',
    '@fontsource-variable/onest/files/onest-latin-wght-normal.woff2',
    '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2',
] as const;

const serve = process.argv.includes('--serve');

for (const path of Object.values(DATASET_FILES)) {
    if (!existsSync(join(ROOT, path))) {
        console.error(
            `${path} is missing — it is committed to the repo; run \`bun run datasets\` to regenerate it.`,
        );
        process.exit(1);
    }
}

rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });

// ---- 1. Bundle TypeScript -------------------------------------------------

console.log('Bundling TypeScript…');
const build = await Bun.build({
    entrypoints: [join(ROOT, 'src/main.ts')],
    outdir: DIST,
    minify: !serve,
    sourcemap: serve ? 'inline' : 'none',
    target: 'browser',
    // The checkers are a dynamic import in main.ts, split into a chunk so
    // pages that only run the provider lookup never download them.
    splitting: true,
    naming: { entry: '[name].js', chunk: 'chunks/[name]-[hash].js' },
});
if (!build.success) {
    console.error('Build failed:');
    for (const log of build.logs) console.error(log);
    process.exit(1);
}

// ---- 2. Static assets -----------------------------------------------------

if (existsSync(PUBL)) cpSync(PUBL, DIST, { recursive: true });

mkdirSync(join(DIST, 'fonts'), { recursive: true });
for (const rel of FONT_FILES) {
    const src = join(NM, rel);
    if (!existsSync(src)) {
        console.error(`Missing font file: ${rel} — did you run \`bun install\`?`);
        process.exit(1);
    }
    cpSync(src, join(DIST, 'fonts', rel.split('/').pop()!));
}

// ---- 2b. Consumer-domain shards -------------------------------------------
//
// The lists used to be inlined into main.js — 203 kB of a 224 kB bundle, so
// every visitor downloaded 12,642 domains to test the one they typed. Sharding
// by hash means the runtime fetches only the shard a domain falls into, and it
// stays exact: no bloom-filter false positives telling someone their domain is
// disposable when it is not.

const shards: ConsumerShard[] = Array.from({ length: SHARD_COUNT }, () => ({ f: [], d: [], a: [] }));
const datasetCounts: Record<DatasetKind, number> = { free: 0, disposable: 0, alias: 0 };

for (const kind of Object.keys(DATASET_FILES) as DatasetKind[]) {
    const domains = parseDatasetText(readFileSync(join(ROOT, DATASET_FILES[kind]), 'utf8'));
    datasetCounts[kind] = domains.length;
    const key = SHARD_KEY[kind];
    for (const domain of domains) {
        shards[Number.parseInt(shardIdFor(domain), 16)]![key].push(domain);
    }
}

const SHARD_DIR = join(DIST, SHARD_BASE_PATH);
mkdirSync(SHARD_DIR, { recursive: true });
let shardBytes = 0;
for (const [i, shard] of shards.entries()) {
    const body = JSON.stringify(shard);
    shardBytes += body.length;
    writeFileSync(join(SHARD_DIR, `${i.toString(16).padStart(2, '0')}.json`), body);
}
console.log(
    `Sharded ${datasetCounts.free + datasetCounts.disposable + datasetCounts.alias} consumer domains ` +
        `(${datasetCounts.free} free, ${datasetCounts.disposable} disposable, ${datasetCounts.alias} alias) ` +
        `into ${SHARD_COUNT} files, ` +
        `${(shardBytes / SHARD_COUNT).toFixed(0)} B average`,
);

// ---- 3. Tailwind ----------------------------------------------------------

console.log('Compiling Tailwind…');
const tw = Bun.spawnSync({
    cmd: [
        'bun',
        'x',
        'tailwindcss',
        '-i',
        CSS,
        '-o',
        join(DIST, 'styles.css'),
        ...(serve ? [] : ['--minify']),
    ],
    cwd: ROOT,
    stdout: 'inherit',
    stderr: 'inherit',
});
if (tw.exitCode !== 0) {
    console.error('Tailwind build failed');
    process.exit(1);
}

// ---- 4. Page rendering ----------------------------------------------------

const TEMPLATE = readFileSync(HTML, 'utf8');

function escapeHtml(s: string): string {
    return s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function render(vars: Record<string, string>): string {
    let html = TEMPLATE;
    const all = {
        NAV: navHtml(new URL(vars.CANONICAL ?? SITE_ORIGIN).pathname),
        ROBOTS: 'index, follow, max-image-preview:large, max-snippet:-1',
        ...vars,
    };
    for (const [k, v] of Object.entries(all)) html = html.replaceAll(`{{${k}}}`, v);
    html = html.replaceAll('{{YEAR}}', YEAR);
    return html;
}

// ---- 4a. Shared page furniture --------------------------------------------

type ToolKey = 'provider' | 'mx' | ToolPage['key'];

/**
 * The form, live region and result containers, for pages that run a check.
 * Guide and index pages have none, which is why this is a placeholder rather
 * than fixed markup in index.html. src/main.ts reads `data-tool` to decide
 * which checker the form runs.
 *
 * The live region has to exist at page load: render.ts used to set aria-live
 * on the report section it injected, which registers the region and its
 * content in the same tick — something screen readers generally do not
 * announce at all. It is a separate element from #result, and carries a
 * one-line summary rather than the report itself, so a lookup announces
 * "Google Workspace — mailbox provider, 5 MX records" instead of reading out
 * every hostname in the evidence table.
 */
function toolSection(tool: ToolKey, placeholder = 'example.com or you@example.com'): string {
    // sm:flex-1, not flex-1: in the stacked mobile layout a zero flex-basis
    // collapsed the input to a sliver, since the column has no spare height.
    return `<form id="check-form" data-tool="${tool}" class="card p-3 sm:p-4 flex flex-col sm:flex-row gap-3" autocomplete="off" novalidate>
                <label for="domain" class="sr-only">Domain or email</label>
                <input
                    id="domain"
                    name="domain"
                    type="text"
                    class="field-input sm:flex-1 min-w-0"
                    placeholder="${escapeHtml(placeholder)}"
                    autocapitalize="off"
                    spellcheck="false"
                    required
                    inputmode="email">${
                        tool === 'dkim'
                            ? `
                <label for="selector" class="sr-only">DKIM selector (optional)</label>
                <input
                    id="selector"
                    name="selector"
                    type="text"
                    class="field-input sm:w-40 min-w-0"
                    placeholder="selector (optional)"
                    autocapitalize="off"
                    spellcheck="false">`
                            : ''
                    }
                <button type="submit" id="check-button" class="btn-primary">
                    <span id="check-button-label">Check</span>
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                        <path d="M1 7h12M8 2l5 5-5 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
                    </svg>
                </button>
            </form>

            <p id="result-status" class="sr-only" role="status" aria-live="polite"></p>
            <div id="result"></div>${tool === 'mx' ? '\n            <div id="result-extra"></div>' : ''}`;
}

const NAV_ITEMS: ReadonlyArray<{ href: string; label: string }> = [
    { href: '/', label: 'Provider lookup' },
    { href: '/mx-lookup/', label: 'MX' },
    { href: toolUrl('spf-checker'), label: 'SPF' },
    { href: toolUrl('dmarc-checker'), label: 'DMARC' },
    { href: toolUrl('email-security-report'), label: 'Full report' },
    { href: '/tools/', label: 'All tools' },
    { href: '/guides/', label: 'Guides' },
];

/** Site navigation under the hero. The current section is marked for assistive tech and styled from it. */
function navHtml(path: string): string {
    // An exact match wins, so /tools/spf-checker/ marks "SPF" and not also
    // "All tools"; failing that, the section the page sits in.
    const exact = NAV_ITEMS.some((n) => n.href === path);
    const current = (href: string) =>
        href === path ||
        (href === '/' && path.startsWith('/provider/')) ||
        (!exact && href !== '/' && path.startsWith(href));
    return `<nav aria-label="Tools" class="site-nav">
                    <ul>${NAV_ITEMS.map(
                        (n) =>
                            `<li><a href="${n.href}"${current(n.href) ? ' aria-current="page"' : ''}>${escapeHtml(n.label)}</a></li>`,
                    ).join('')}</ul>
                </nav>`;
}

function faqSection(id: string, heading: string, faq: readonly Faq[]): string {
    return `
        <section class="card p-6 sm:p-8 flex flex-col gap-6" aria-labelledby="${id}">
            <div class="flex flex-col gap-1">
                <p class="eyebrow">FAQ</p>
                <h2 id="${id}" class="display-name">${escapeHtml(heading)}</h2>
            </div>${faq
                .map(
                    ({ q, a }) => `
                <div class="flex flex-col gap-1.5">
                    <h3 class="text-ink font-semibold text-[1.05rem]">${escapeHtml(q)}</h3>
                    <p class="text-ink-muted text-[0.95rem]">${escapeHtml(a)}</p>
                </div>`,
                )
                .join('')}
        </section>`;
}

function faqLd(url: string, faq: readonly Faq[]): Record<string, unknown> {
    return {
        '@type': 'FAQPage',
        '@id': `${url}#faq`,
        inLanguage: 'en',
        isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
        mainEntity: faq.map(({ q, a }) => ({
            '@type': 'Question',
            name: q,
            acceptedAnswer: { '@type': 'Answer', text: a },
        })),
    };
}

function breadcrumbLd(url: string, trail: Array<{ name: string; url: string }>): Record<string, unknown> {
    return {
        '@type': 'BreadcrumbList',
        '@id': `${url}#breadcrumb`,
        itemListElement: [{ name: 'Email Service Checker', url: `${SITE_ORIGIN}/` }, ...trail].map(
            (t, i) => ({
                '@type': 'ListItem',
                position: i + 1,
                name: t.name,
                item: t.url,
            }),
        ),
    };
}

/** Cards linking to each checker, shared by the homepage and the tools index. */
function toolCards(): string {
    const cards = TOOLS.map((t) => ({ href: toolUrl(t.slug), name: t.name, summary: t.summary }));
    const mx = {
        href: '/mx-lookup/',
        name: 'MX Lookup',
        summary:
            'Mail servers, priorities and addresses, with checks that each one can actually receive mail.',
    };
    // The all-in-one report leads; the MX lookup sits with the other checkers.
    const items = [cards[0]!, mx, ...cards.slice(1)];
    return `<ul class="tool-grid">${items
        .map(
            (t) => `
                <li><a class="tool-card" href="${t.href}">
                    <span class="tool-card-name">${escapeHtml(t.name)}</span>
                    <span class="tool-card-summary">${escapeHtml(t.summary)}</span>
                </a></li>`,
        )
        .join('')}
            </ul>`;
}

function guideList(guides: readonly Guide[]): string {
    return `<ul class="flex flex-col gap-4">${guides
        .map(
            (g) => `
                <li class="flex flex-col gap-1">
                    <a class="text-[1.05rem] font-semibold" href="${guideUrl(g.slug)}">${escapeHtml(g.title)}</a>
                    <span class="text-ink-muted text-[0.95rem]">${escapeHtml(g.description)}</span>
                </li>`,
        )
        .join('')}
            </ul>`;
}

const PUBLISHER_LD = {
    '@type': 'Organization',
    '@id': `${SITE_ORIGIN}/#publisher`,
    name: 'Email Service Checker',
    url: SITE_ORIGIN,
    logo: {
        '@type': 'ImageObject',
        url: `${SITE_ORIGIN}/logo.webp`,
    },
};

// Shared source of truth for the homepage FAQ — rendered both as visible
// HTML (see homeContentSection) and as FAQPage structured data below, so the
// two can never drift apart.
const FAQ: ReadonlyArray<{ q: string; a: string }> = [
    {
        q: 'How do I check an email domain?',
        a: "Enter the domain, or any address on it, in the checker at the top of this page. It reads the domain's public MX records and tells you three things: which provider, gateway or forwarder handles its mail; whether the domain is a free consumer mailbox (like Gmail) or a disposable throwaway service; and whether it can receive email at all, since a domain with no MX records, or a null MX, cannot.",
    },
    {
        q: 'How do I find out who my email provider is?',
        a: "Enter your domain or email address — everything after the @ — in the checker at the top of this page. It reads the domain's public MX records over DNS and matches them against 160+ known services, so you instantly see whether Google Workspace, Microsoft 365, Proton, Fastmail, a security gateway, or something else is handling the mail.",
    },
    {
        q: 'How can I check the email service provider for any domain?',
        a: 'Type the domain into the form above and press Check. Every domain that receives email publishes MX (Mail Exchange) records in DNS, and this email provider checker resolves them and names the service behind them. It works for any domain, not just your own — handy for vetting a customer, vendor, or competitor.',
    },
    {
        q: 'Can I find my email provider without logging in anywhere?',
        a: "Yes. The lookup uses only public DNS records, so you never sign in or share a password — you just need the domain name. That is also why it can identify the provider for a domain you don't control.",
    },
    {
        q: 'What is an email service provider?',
        a: 'An email service provider is the company that runs the mail servers for a domain, where messages are received and inboxes live. Common providers are Google Workspace and Microsoft 365 for business, and Gmail, Yahoo, iCloud, and Proton for personal mail. A domain can also route mail through a security gateway or forwarder that sits in front of the real provider.',
    },
    {
        q: 'Why does the checker sometimes show a gateway or forwarder instead of a mailbox?',
        a: 'Some domains point their MX records at a spam-filtering gateway (such as Proofpoint or Mimecast) or at a forwarding service rather than at the final mailbox. In those cases the MX records reveal the relay, and the real mailbox provider can be hidden behind it. The report labels this so you know exactly what you are looking at.',
    },
];

// Emitted on every page, not just the homepage: provider pages carry
// `isPartOf: { '@id': '…/#website' }`, and that reference used to dangle
// because the node it points at only existed on the homepage.
// No potentialAction/SearchAction here. It existed only to feed Google's
// Sitelinks Searchbox, which Google announced as deprecated on 2024-10-21 and
// removed from results on 2024-11-21, along with the Search Console report and
// the Rich Results Test highlight. It was also the site's only structured data
// that failed validation: the required 'query-input' key is a Google extension,
// not a schema.org property, so it was invalid markup feeding a dead feature.
//
// The capability itself is real and still works: /?domain=example.com runs the
// lookup on load (see src/main.ts). If a future consumer wants that advertised
// again, a SearchAction without 'query-input' would be valid schema.org.
const WEBSITE_LD = {
    '@type': 'WebSite',
    '@id': `${SITE_ORIGIN}/#website`,
    url: SITE_ORIGIN,
    name: 'Email Service Checker',
    publisher: { '@id': `${SITE_ORIGIN}/#publisher` },
    inLanguage: 'en',
};

// The site is a free, no-signup browser tool, and every competitor ranking
// above it in this niche is marked up as one. Declaring it is accurate and
// costs nothing.
//
// Deliberately NO aggregateRating. There are no reviews to aggregate, and
// review markup that nothing on the page substantiates violates Google's
// structured data policy however common it is in this niche.
const WEBAPP_LD = {
    '@type': 'WebApplication',
    '@id': `${SITE_ORIGIN}/#webapp`,
    name: 'Email Service Checker',
    url: SITE_ORIGIN,
    applicationCategory: 'UtilitiesApplication',
    operatingSystem: 'Any',
    browserRequirements: 'Requires JavaScript',
    inLanguage: 'en',
    isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
    publisher: { '@id': `${SITE_ORIGIN}/#publisher` },
    description:
        "Reads a domain's public MX records in the browser and identifies the email provider, security gateway or forwarder behind them.",
    // Free with no account, which is the honest reading of Offer price 0.
    offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
    },
    featureList: [
        'Email domain checker and email provider lookup by domain or email address',
        'MX record lookup with priorities',
        `Identifies ${PROVIDERS.length} mailbox providers, security gateways, forwarders and relays`,
        'Flags free, disposable and alias mailbox domains',
        'SPF record validation with DNS and void lookup counting',
        'DMARC validation against RFC 9989',
        'MTA-STS, TLS-RPT, DANE and BIMI checks',
        'Runs entirely in the browser over public DNS',
        'No sign-in and no data stored',
    ],
};

const HOMEPAGE_LD = JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
        PUBLISHER_LD,
        WEBSITE_LD,
        WEBAPP_LD,
        {
            '@type': 'FAQPage',
            '@id': `${SITE_ORIGIN}/#faq`,
            inLanguage: 'en',
            isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
            mainEntity: FAQ.map(({ q, a }) => ({
                '@type': 'Question',
                name: q,
                acceptedAnswer: { '@type': 'Answer', text: a },
            })),
        },
    ],
});

function providerJsonLd(p: Provider): string {
    const slug = providerSlug(p);
    const url = `${SITE_ORIGIN}/provider/${slug}/`;
    const profile = PROFILES.get(slug);
    return JSON.stringify({
        '@context': 'https://schema.org',
        '@graph': [
            PUBLISHER_LD,
            WEBSITE_LD,
            breadcrumbLd(url, [
                { name: 'Providers', url: PROVIDERS_URL },
                { name: p.name, url },
            ]),
            ...(profile?.faq.length ? [faqLd(url, profile.faq)] : []),
            {
                '@type': 'WebPage',
                '@id': `${url}#webpage`,
                url,
                name: `${p.name} — ${CATEGORY_LABEL[p.category]}`,
                description: providerDescription(p),
                inLanguage: 'en',
                isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
                // WebPage.breadcrumb is the property that ties the two
                // together; without it the BreadcrumbList sat in the graph
                // unattached to the page it describes.
                breadcrumb: { '@id': `${url}#breadcrumb` },
                publisher: { '@id': `${SITE_ORIGIN}/#publisher` },
                about: {
                    '@type': 'Organization',
                    name: p.name,
                    ...(p.url ? { url: p.url, sameAs: p.url } : {}),
                },
            },
        ],
    });
}

const PROVIDERS_URL = `${SITE_ORIGIN}/provider/`;
const CATEGORY_ORDER: ReadonlyArray<Provider['category']> = [
    'mailbox',
    'consumer',
    'gateway',
    'forwarder',
    'relay',
    'parking',
];

const CATEGORY_DESCRIPTION: Record<Provider['category'], string> = {
    mailbox:
        'A mailbox provider runs the inboxes where people read and send mail. Domains that point their MX records here have their email hosted directly by this service.',
    consumer:
        "Consumer mailbox services run personal email accounts. A domain whose MX records point here is using the provider's free or low-cost mailbox.",
    gateway:
        'A security gateway sits in front of the real mailbox to filter spam, phishing, and malware before mail reaches its destination. Inspection alone cannot tell you which mailbox provider sits behind it.',
    forwarder:
        'A forwarder accepts mail at one address and re-sends it to another. The final mailbox is invisible from MX records alone — the forwarder is just a relay.',
    relay: 'An inbound relay accepts mail over SMTP and hands it off to an application via API or webhook. There is no human inbox at the other end.',
    parking:
        'Domain-parking and aftermarket services publish MX records that point at black-hole servers. Mail sent to a parked domain is almost always silently discarded.',
};

function categoryArticle(c: Provider['category']): string {
    return /^[aeiou]/i.test(CATEGORY_LABEL[c]) ? 'an' : 'a';
}

// Leads on the MX records rather than the category, because that is how people
// search for these pages: "google workspace mx records" is 720 US searches a
// month against 0 for the category phrasing. The category still follows in the
// same sentence, and the hero lede and eyebrow state it outright.
function describeProvider(p: Provider): string {
    const label = CATEGORY_LABEL[p.category].toLowerCase();
    return `${p.name} MX records end in ${p.matchers.map((m) => `.${m}`).join(', ')}. ${p.name} is ${categoryArticle(p.category)} ${label}.`;
}

// The meta description. With a profile, the templated MX sentence is followed
// by the first sentence of the summary, so no two pages share a description.
function providerDescription(p: Provider): string {
    const lead = describeProvider(p);
    const profile = PROFILES.get(providerSlug(p));
    if (!profile?.summary.length) return lead;
    const first = plain(profile.summary[0]!).match(/^.*?[.!?](?=\s|$)/)?.[0] ?? '';
    return first ? `${lead} ${first}` : lead;
}

/** Strips the `backtick` markup profiles use for hostnames, for meta tags and JSON-LD. */
function plain(s: string): string {
    return s.replace(/`([^`]+)`/g, '$1');
}

/** Escapes profile text and renders its `backtick` spans as code. */
function inline(s: string): string {
    return escapeHtml(s).replace(/`([^`]+)`/g, '<code class="break-all">$1</code>');
}

// The neighbours that follow this provider in its category, wrapping round.
// It used to be the first eight of the category on every page, so the same
// eight providers collected every link and the rest had none: their pages
// were reachable only from the sitemap.
function relatedProviders(p: Provider, limit = 8): Provider[] {
    const same = PROVIDERS.filter((o) => o.category === p.category);
    const i = same.findIndex((o) => o.name === p.name);
    const rotated = [...same.slice(i + 1), ...same.slice(0, i)];
    return rotated.slice(0, limit);
}

// Providers that people routinely conflate, where landing on the wrong page
// wastes the visit. "gmail mx records" is 880 US searches a month and covers
// two different intents: the consumer service, and the records you point a
// custom domain at. Those are Google Workspace's, not Gmail's, so each page
// says so and links across.
const CONFUSABLE: Record<string, { slug: string; text: string }> = {
    gmail: {
        slug: 'google-workspace',
        text: 'Setting Gmail up on your own domain? You want the Google Workspace records, not these. A Workspace domain publishes aspmx.l.google.com, while gmail.com itself publishes gmail-smtp-in.l.google.com.',
    },
    'google-workspace': {
        slug: 'gmail',
        text: 'Checking a plain @gmail.com address instead? That is consumer Gmail, and it publishes different MX hosts from a Google Workspace domain.',
    },
    'microsoft-365': {
        slug: 'microsoft-365-us-gov',
        text: 'Seeing mail.protection.office365.us instead? That is a GCC High or DoD tenant in the US Government cloud, which has its own MX and SPF records.',
    },
    'microsoft-365-us-gov': {
        slug: 'microsoft-365',
        text: 'A domain whose MX ends in mail.protection.outlook.com is on commercial Microsoft 365, not the GCC High or DoD sovereign cloud.',
    },
    'microsoft-365-germany': {
        slug: 'microsoft-365',
        text: 'Tenants moved out of Microsoft Cloud Deutschland now publish the global Microsoft 365 records.',
    },
    'yahoo-mail': {
        slug: 'aol-mail',
        text: 'An MX of mx-aol.mail.gm0.yahoodns.net sits inside Yahoo’s network but serves AOL Mail, which runs on Yahoo’s infrastructure.',
    },
    'aol-mail': {
        slug: 'yahoo-mail',
        text: 'AOL Mail runs on Yahoo’s mail network, so other hosts under yahoodns.net are Yahoo Mail itself.',
    },
};

function confusableNote(slug: string): string {
    const other = CONFUSABLE[slug];
    if (!other) return '';
    return `
            <div class="flex flex-col gap-2">
                <p class="eyebrow">Easily confused</p>
                <p class="text-ink-muted text-[0.95rem]">${escapeHtml(other.text)} <a href="/provider/${other.slug}/">See ${escapeHtml(
                    PROVIDERS.find((q) => providerSlug(q) === other.slug)?.name ?? other.slug,
                )} MX records</a>.</p>
            </div>`;
}

// The category paragraph is identical on every page in a category, up to 60 of
// them. Where a profile says what the service actually is, that paragraph is
// only shared boilerplate, so the page links to the one place that explains
// the category instead. Pages without a profile still get it inline.
function categoryExplainer(p: Provider, hasProfile: boolean): string {
    const question = `What is ${categoryArticle(p.category)} ${escapeHtml(CATEGORY_LABEL[p.category].toLowerCase())}?`;
    if (hasProfile)
        return `<p class="text-sm"><a href="/provider/#${escapeHtml(p.category)}">${question} →</a></p>`;
    return `
            <div class="flex flex-col gap-2">
                <p class="eyebrow">${question}</p>
                <p class="text-ink-muted text-[0.95rem]">${escapeHtml(CATEGORY_DESCRIPTION[p.category])}</p>
            </div>`;
}

// Point the SPF and DKIM rows at the guides that explain them in depth.
const AUTH_GUIDE: Record<'spf' | 'dkim', { slug: string; label: string }> = {
    spf: { slug: 'how-to-create-an-spf-record', label: 'How to create an SPF record' },
    dkim: { slug: 'what-is-dkim', label: 'What is DKIM?' },
};

function guideLink(kind: 'spf' | 'dkim'): string {
    const g = AUTH_GUIDE[kind];
    return ` <a class="whitespace-nowrap" href="${guideUrl(g.slug)}">${escapeHtml(g.label)} →</a>`;
}

function profileBody(p: Provider, profile: ProviderProfile): string {
    const block = (eyebrow: string, body: string) => `
            <div class="flex flex-col gap-2">
                <p class="eyebrow">${escapeHtml(eyebrow)}</p>
                ${body}
            </div>`;
    const parts: string[] = [];
    parts.push(
        `<div class="flex flex-col gap-3">${profile.summary
            .map((para) => `<p class="text-ink-muted text-[0.95rem]">${inline(para)}</p>`)
            .join('')}</div>`,
    );
    if (profile.facts.length)
        parts.push(
            block(
                `${p.name} at a glance`,
                `<dl class="profile-facts">${profile.facts
                    .map((f) => `<dt>${escapeHtml(f.label)}</dt><dd>${inline(f.value)}</dd>`)
                    .join('')}</dl>`,
            ),
        );
    if (profile.mx)
        parts.push(`
            <div class="flex flex-col gap-2">
                <table class="mx-table">
                    <caption class="eyebrow">${escapeHtml(p.name)} MX records</caption>
                    <thead><tr><th scope="col" class="mx-prio">Priority</th><th scope="col">Mail server</th></tr></thead>
                    <tbody>${profile.mx.records
                        .map(
                            (r) =>
                                `<tr><td class="mx-prio">${r.priority ?? '–'}</td><td class="break-all">${escapeHtml(r.host)}</td></tr>`,
                        )
                        .join('')}</tbody>
                </table>
                <p class="text-ink-muted text-sm">${inline(profile.mx.context)}</p>
            </div>`);
    if (profile.spf || profile.dkim) {
        const rows: string[] = [];
        if (profile.spf)
            rows.push(
                `<dt>SPF</dt><dd>${/\s/.test(plain(profile.spf)) ? inline(profile.spf) : `<code class="break-all">${escapeHtml(plain(profile.spf))}</code>`}${guideLink('spf')}</dd>`,
            );
        if (profile.dkim) rows.push(`<dt>DKIM</dt><dd>${inline(profile.dkim)}${guideLink('dkim')}</dd>`);
        parts.push(block('Sending authentication', `<dl class="profile-facts">${rows.join('')}</dl>`));
    }
    if (profile.notes.length)
        parts.push(
            block(
                'Worth knowing',
                `<ul class="flex flex-col gap-2 text-ink-muted text-[0.95rem] list-disc pl-5">${profile.notes
                    .map((n) => `<li>${inline(n)}</li>`)
                    .join('')}</ul>`,
            ),
        );
    if (profile.setupDocs)
        parts.push(
            `<p class="text-sm"><a href="${escapeHtml(profile.setupDocs)}" target="_blank" rel="noopener">${escapeHtml(p.name)} setup documentation →</a></p>`,
        );
    parts.push(
        block(
            `${p.name} — common questions`,
            profile.faq
                .map(
                    ({ q, a }) => `
                <div class="flex flex-col gap-1">
                    <h3 class="text-ink font-semibold text-[1rem]">${escapeHtml(q)}</h3>
                    <p class="text-ink-muted text-[0.95rem]">${inline(a)}</p>
                </div>`,
                )
                .join(''),
        ),
    );
    parts.push(`
            <details class="text-sm text-ink-muted">
                <summary class="cursor-pointer">Sources</summary>
                <ul class="flex flex-col gap-1 pt-2">${profile.sources
                    .map(
                        (u) =>
                            `<li class="break-all"><a href="${escapeHtml(u)}" target="_blank" rel="noopener nofollow">${escapeHtml(u)}</a></li>`,
                    )
                    .join('')}</ul>
            </details>`);
    return parts.join('\n');
}

function profileSection(p: Provider): string {
    const slug = providerSlug(p);
    const profile = PROFILES.get(slug);
    const related = relatedProviders(p);
    const matchersList = p.matchers
        .map(
            (m) =>
                `<li class="font-mono text-ink">·&nbsp;&nbsp;<code class="break-all">.${escapeHtml(m)}</code></li>`,
        )
        .join('');
    const relatedList = related.length
        ? `<div class="flex flex-col gap-2">
                <p class="eyebrow">Other ${escapeHtml(CATEGORY_LABEL[p.category].toLowerCase())}s</p>
                <ul class="flex flex-wrap gap-2">
                    ${related.map((r) => `<li><a class="btn-ghost text-xs" href="/provider/${providerSlug(r)}/">${escapeHtml(r.name)}</a></li>`).join('')}
                </ul>
                <p class="text-sm"><a href="/provider/#${escapeHtml(p.category)}">All ${escapeHtml(CATEGORY_LABEL[p.category].toLowerCase())}s →</a></p>
            </div>`
        : '';
    return `
        <section class="card p-6 sm:p-8 flex flex-col gap-6" data-provider="${escapeHtml(slug)}" itemscope itemtype="https://schema.org/Organization">
            ${p.url ? `<link itemprop="sameAs" href="${escapeHtml(p.url)}">` : ''}
            <div class="flex items-start justify-between gap-3">
                <div class="flex flex-col gap-1 min-w-0">
                    <p class="eyebrow">Provider profile</p>
                    <h2 class="display-name break-words" itemprop="name">${escapeHtml(p.name)}</h2>
                </div>
                <span class="cat-badge cat-${p.category}">${escapeHtml(CATEGORY_LABEL[p.category])}</span>
            </div>

            <p class="text-ink-muted" itemprop="description">${escapeHtml(describeProvider(p))}</p>
${profile ? profileBody(p, profile) : ''}

            ${categoryExplainer(p, Boolean(profile?.summary.length))}

            <div class="flex flex-col gap-2">
                <p class="eyebrow">MX hostname patterns</p>
                <ul class="flex flex-col gap-1 text-sm">${matchersList}</ul>
            </div>

            ${confusableNote(slug)}

            ${p.url ? `<p class="text-sm"><a href="${escapeHtml(p.url)}" target="_blank" rel="noopener">Official site →</a></p>` : ''}

            ${relatedList}

            <p class="text-sm text-ink-muted pt-4 border-t border-crust">
                Want to inspect a different domain? Use the form above, or <a href="/">go back to the homepage</a>.
            </p>
        </section>`;
}

function breadcrumbHtml(items: Array<{ name: string; href?: string }>): string {
    const parts = items.map((it, i) => {
        const isLast = i === items.length - 1;
        const inner = isLast
            ? `<span aria-current="page">${escapeHtml(it.name)}</span>`
            : `<a href="${escapeHtml(it.href ?? '/')}" class="hover:text-ink">${escapeHtml(it.name)}</a>`;
        return `<li>${inner}</li>`;
    });
    return `<nav aria-label="Breadcrumb" class="w-full">
        <ol class="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-ink-muted text-xs">
            ${parts.join('<li aria-hidden="true" class="text-ink-muted">/</li>')}
        </ol>
    </nav>`;
}

// Homepage-only content: a short how-to guide plus an FAQ. Targets the
// informational "how to find out who my email provider is" queries and backs
// the FAQPage structured data in HOMEPAGE_LD. Rendered only on the homepage so
// it is not duplicated across the per-provider pages.
function homeContentSection(): string {
    const faqHtml = FAQ.map(
        ({ q, a }) => `
                <div class="flex flex-col gap-1.5">
                    <h3 class="text-ink font-semibold text-[1.05rem]">${escapeHtml(q)}</h3>
                    <p class="text-ink-muted text-[0.95rem]">${escapeHtml(a)}</p>
                </div>`,
    ).join('');

    return `
        <section class="card p-6 sm:p-8 flex flex-col gap-5">
            <div class="flex flex-col gap-1">
                <p class="eyebrow">Guide</p>
                <h2 class="display-name">How to find out who your email provider is</h2>
            </div>
            <p class="text-ink-muted">Every domain that can receive email advertises its mail servers in public DNS through <strong>MX (Mail Exchange) records</strong>. Reading those records tells you which email service provider a domain uses — no login or password required. Here is how to check it:</p>
            <ol class="flex flex-col gap-3 text-ink-muted text-[0.95rem] list-decimal pl-5 marker:text-ink-muted">
                <li>Take the domain you want to look up — for an email address, that is everything after the <code>@</code>.</li>
                <li>Enter it in the checker at the top of this page and press Check.</li>
                <li>The tool resolves the domain's MX records over DNS and matches them against 160+ known providers.</li>
                <li>You get the provider name, its category — mailbox, gateway, forwarder, or relay — and the raw MX records as evidence.</li>
            </ol>
            <p class="text-ink-muted text-[0.95rem]">If you would rather read the records than the verdict, the <a href="/mx-lookup/">MX lookup</a> shows the same result with the mail exchangers and their priorities up front. To see which services it can name, browse <a href="/provider/">all ${PROVIDERS.length} providers</a>.</p>
        </section>

        <section class="card p-6 sm:p-8 flex flex-col gap-5" aria-labelledby="security-heading">
            <div class="flex flex-col gap-1">
                <p class="eyebrow">Email security</p>
                <h2 id="security-heading" class="display-name">How securely is it configured?</h2>
            </div>
            <p class="text-ink-muted">Knowing who runs a domain's mail is half the picture. These checks read the rest of its public DNS to show whether its email can be spoofed, and whether it can be delivered securely. Like the lookup above, they run in your browser.</p>
            ${toolCards()}
            <p class="text-ink-muted text-[0.95rem]">New to this? Start with <a href="${guideUrl('spf-dkim-dmarc-explained')}">SPF, DKIM and DMARC explained</a>, or browse all <a href="/guides/">email security guides</a>.</p>
        </section>

        <section class="card p-6 sm:p-8 flex flex-col gap-6" aria-labelledby="faq-heading">
            <div class="flex flex-col gap-1">
                <p class="eyebrow">FAQ</p>
                <h2 id="faq-heading" class="display-name">Checking email providers — common questions</h2>
            </div>${faqHtml}
        </section>`;
}

// ---- 5. Emit homepage -----------------------------------------------------

writeFileSync(
    join(DIST, 'index.html'),
    render({
        // "email domain checker" and "check email domain" are the highest-volume
        // searches this page appears for, but it sits at the bottom of page one
        // for them while ranking first for the "email provider checker"
        // phrasing. None of the title, description, eyebrow or FAQ used the
        // word "domain" in that sense. The title leads with the phrase and keeps
        // "email provider" so the queries it already wins stay matched.
        TITLE: "Email Domain Checker: Find Any Domain's Email Provider | Email Service Checker",
        DESCRIPTION:
            'Check any email domain in seconds: see who runs its mail (Google Workspace, Microsoft 365, Proton, Zoho and 160+ others), whether it is a free or disposable mailbox, and whether it can receive email at all.',
        CANONICAL: `${SITE_ORIGIN}/`,
        OG_TITLE: "Email Domain Checker: Find Any Domain's Email Provider",
        OG_DESCRIPTION: "Type a domain or email address and we'll check which service is running its email.",
        JSON_LD: HOMEPAGE_LD,
        BREADCRUMBS: '',
        HERO_EYEBROW: 'Email domain checker',
        // The H1 used to be "What's actually handling the mail?", which carried
        // the voice but none of the language anyone searches. "email provider
        // lookup" is the term the closest competitor ranks 3rd-4th for while
        // this site sits 16th or off the page. The old line is kept as the
        // opening of the lede, so the tone survives one line lower.
        HERO_TITLE: 'Email provider <em>lookup</em> for any domain',
        HERO_LEDE:
            "What's actually handling the mail? Type a domain or email address and we'll check which service runs it, straight from public MX records: Google, Microsoft, Proton, Apple, and 160+ others.",
        TOOL_SECTION: toolSection('provider'),
        PROFILE_SECTION: '',
        CONTENT_SECTION: homeContentSection(),
    }),
);

// ---- 6. Emit per-provider pages ------------------------------------------

const providerSlugs = new Set(PROVIDERS.map(providerSlug));
for (const slug of PROFILES.keys()) {
    if (!providerSlugs.has(slug)) {
        console.error(`data/provider-profiles/${slug}.json has no matching provider in src/providers.ts`);
        process.exit(1);
    }
}

const seen = new Set<string>();
for (const p of PROVIDERS) {
    const slug = providerSlug(p);
    if (seen.has(slug)) {
        console.error(`Slug collision: ${slug} (provider "${p.name}")`);
        process.exit(1);
    }
    seen.add(slug);

    const dir = join(DIST, 'provider', slug);
    mkdirSync(dir, { recursive: true });
    // "<name> MX Records" rather than "<name> — <category>": it is what the
    // page actually shows, it is the phrasing with the search volume behind it,
    // and it is shorter, so fewer titles get truncated in the results (7 over
    // 60 characters instead of 18). The category moves to the eyebrow.
    const title = `${p.name} MX Records | Email Service Checker`;
    writeFileSync(
        join(dir, 'index.html'),
        render({
            TITLE: title,
            DESCRIPTION: PROFILES.get(slug)?.summary.length
                ? providerDescription(p)
                : `${describeProvider(p)} Check whether any domain uses it.`,
            CANONICAL: `${SITE_ORIGIN}/provider/${slug}/`,
            OG_TITLE: `${p.name} MX Records`,
            OG_DESCRIPTION: providerDescription(p),
            JSON_LD: providerJsonLd(p),
            ...(PROFILES.get(slug)?.noindex ? { ROBOTS: 'noindex, follow' } : {}),
            BREADCRUMBS: breadcrumbHtml([
                { name: 'Home', href: '/' },
                { name: 'Providers', href: '/provider/' },
                { name: p.name },
            ]),
            HERO_EYEBROW: escapeHtml(CATEGORY_LABEL[p.category]),
            HERO_TITLE: `${escapeHtml(p.name)} <em>MX records</em>`,
            HERO_LEDE: `${p.name} is ${categoryArticle(p.category)} ${CATEGORY_LABEL[p.category].toLowerCase()}. Type any domain below to see if its email runs through ${p.name}.`,
            TOOL_SECTION: toolSection('provider'),
            PROFILE_SECTION: profileSection(p),
            CONTENT_SECTION: '',
        }),
    );
}

// ---- 6a. Emit the provider index --------------------------------------------

// Every provider page linked from one place, grouped by category. Before this
// existed most provider pages had no plain-HTML link pointing at them at all:
// the result card links to them, but only after a lookup runs in JavaScript.
writeFileSync(
    join(DIST, 'provider', 'index.html'),
    render({
        TITLE: `Email Providers by MX Record: ${PROVIDERS.length} Services | Email Service Checker`,
        DESCRIPTION: `The ${PROVIDERS.length} mailbox providers, consumer mail services, security gateways, forwarders and email APIs this checker recognises from a domain's MX records, with the hostnames that identify each one.`,
        CANONICAL: PROVIDERS_URL,
        OG_TITLE: 'Email providers by MX record',
        OG_DESCRIPTION: `Every service the checker recognises, and the MX hostnames that identify it.`,
        JSON_LD: JSON.stringify({
            '@context': 'https://schema.org',
            '@graph': [
                PUBLISHER_LD,
                WEBSITE_LD,
                breadcrumbLd(PROVIDERS_URL, [{ name: 'Providers', url: PROVIDERS_URL }]),
                {
                    '@type': 'CollectionPage',
                    '@id': `${PROVIDERS_URL}#webpage`,
                    url: PROVIDERS_URL,
                    name: 'Email providers by MX record',
                    inLanguage: 'en',
                    isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
                    breadcrumb: { '@id': `${PROVIDERS_URL}#breadcrumb` },
                },
            ],
        }),
        BREADCRUMBS: breadcrumbHtml([{ name: 'Home', href: '/' }, { name: 'Providers' }]),
        HERO_EYEBROW: 'Providers',
        HERO_TITLE: 'Email providers <em>by MX record</em>',
        HERO_LEDE: `The ${PROVIDERS.length} services this checker recognises. Each page lists the MX hostnames that give the service away.`,
        TOOL_SECTION: '',
        PROFILE_SECTION: '',
        CONTENT_SECTION: CATEGORY_ORDER.map((c) => {
            const list = PROVIDERS.filter((p) => p.category === c);
            return `
        <section id="${c}" class="card p-6 sm:p-8 flex flex-col gap-4" aria-labelledby="${c}-heading">
            <div class="flex flex-col gap-1">
                <p class="eyebrow">${list.length} services</p>
                <h2 id="${c}-heading" class="display-name">${escapeHtml(CATEGORY_LABEL[c])}s</h2>
            </div>
            <p class="text-ink-muted text-[0.95rem]">${escapeHtml(CATEGORY_DESCRIPTION[c])}</p>
            <ul class="flex flex-wrap gap-2">${list
                .map(
                    (p) =>
                        `<li><a class="btn-ghost text-xs" href="/provider/${providerSlug(p)}/">${escapeHtml(p.name)}</a></li>`,
                )
                .join('')}</ul>
        </section>`;
        }).join(''),
    }),
);

// ---- 6b. Emit the MX lookup page -----------------------------------------

// A second entry point for the same lookup, aimed at people who want to read
// the MX records themselves rather than be told which provider runs the mail.
// The tool already resolves MX over DoH and renders a priority-sorted evidence
// table, so this is the existing capability under the name people search for —
// not a doorway. Its guide and FAQ are deliberately disjoint from the
// homepage's so the two pages are not near-duplicates competing with
// each other.
const MX_FAQ: ReadonlyArray<{ q: string; a: string }> = [
    {
        q: 'What is an MX record?',
        a: 'An MX (Mail Exchange) record is a DNS record that names the server responsible for receiving email for a domain. When someone sends a message to you@example.com, their mail server looks up the MX records for example.com to find out where to deliver it. The records are public, so anyone can read them for any domain.',
    },
    {
        q: 'How do I look up the MX records for a domain?',
        a: 'Enter the domain in the form above and press Check. This MX lookup resolves the records over DNS and lists every mail exchanger it finds, with its priority, exactly as published. You do not need access to the domain or any credentials, because MX records are public DNS data.',
    },
    {
        q: 'What does the priority number in an MX record mean?',
        a: 'Priority (also called preference) decides the order in which sending servers try each host. The lowest number is tried first, so a record with priority 1 is preferred over one with priority 10. Equal numbers are treated as interchangeable and share the load. The value itself is arbitrary; only the relative order matters.',
    },
    {
        q: 'Why does a domain have more than one MX record?',
        a: 'Redundancy. If the preferred mail exchanger is unreachable, the sending server falls back to the next lowest priority, so mail queues rather than bounces. Large providers publish several hosts as a matter of course: Google Workspace and Microsoft 365 both do.',
    },
    {
        q: 'What does it mean if a domain has no MX records?',
        a: 'It means the domain is not set up to receive email, and mail sent to it will usually bounce. This is normal and often deliberate for a domain used only for a website, or for a parked domain. Note that a domain with no MX records can still send email, since sending is governed by SPF, DKIM and DMARC rather than by MX.',
    },
    {
        q: 'How soon do MX record changes show up in a lookup?',
        a: 'Each record carries a TTL (time to live) telling resolvers how long to cache it, commonly between five minutes and a few hours. Until that expires, some resolvers keep serving the old answer, which is why a change can appear live in one place and not another. This lookup queries public resolvers directly, so it reflects what they are currently serving.',
    },
];

function mxContentSection(): string {
    const faqHtml = MX_FAQ.map(
        ({ q, a }) => `
                <div class="flex flex-col gap-1.5">
                    <h3 class="text-ink font-semibold text-[1.05rem]">${escapeHtml(q)}</h3>
                    <p class="text-ink-muted text-[0.95rem]">${escapeHtml(a)}</p>
                </div>`,
    ).join('');

    return `
        <section class="card p-6 sm:p-8 flex flex-col gap-5">
            <div class="flex flex-col gap-1">
                <p class="eyebrow">Guide</p>
                <h2 class="display-name">How to read an MX record lookup</h2>
            </div>
            <p class="text-ink-muted">Every domain that receives email publishes one or more <strong>MX (Mail Exchange) records</strong> in public DNS, naming the servers that accept mail on its behalf. A lookup returns them in priority order, and there are three things worth reading in the result:</p>
            <ol class="flex flex-col gap-3 text-ink-muted text-[0.95rem] list-decimal pl-5 marker:text-ink-muted">
                <li><strong>The priority.</strong> Lowest is tried first. A domain with hosts at 1 and 10 prefers the first and falls back to the second only when it cannot be reached.</li>
                <li><strong>The hostnames.</strong> These usually give away who runs the mail. Anything ending in <code>aspmx.l.google.com</code> is Google Workspace; <code>mail.protection.outlook.com</code> is Microsoft 365.</li>
                <li><strong>How many there are.</strong> One host is a single point of failure; several mean mail queues elsewhere if the first is down.</li>
            </ol>
            <p class="text-ink-muted text-[0.95rem]">This lookup also matches the hostnames against 160+ known services, so alongside the raw records you get the name of the provider, and whether it is a mailbox, a security gateway, or a forwarder. If that is what you are after, the <a href="/">email provider checker</a> presents the same lookup provider-first.</p>
        </section>

        <section class="card p-6 sm:p-8 flex flex-col gap-6" aria-labelledby="mx-faq-heading">
            <div class="flex flex-col gap-1">
                <p class="eyebrow">FAQ</p>
                <h2 id="mx-faq-heading" class="display-name">MX records: common questions</h2>
            </div>${faqHtml}
        </section>`;
}

const MX_URL = `${SITE_ORIGIN}/mx-lookup/`;
const MX_LOOKUP_LD = JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
        PUBLISHER_LD,
        WEBSITE_LD,
        WEBAPP_LD,
        {
            '@type': 'BreadcrumbList',
            '@id': `${MX_URL}#breadcrumb`,
            itemListElement: [
                {
                    '@type': 'ListItem',
                    position: 1,
                    name: 'Email Service Checker',
                    item: `${SITE_ORIGIN}/`,
                },
                { '@type': 'ListItem', position: 2, name: 'MX Lookup', item: MX_URL },
            ],
        },
        {
            '@type': 'WebPage',
            '@id': `${MX_URL}#webpage`,
            url: MX_URL,
            name: 'MX Lookup',
            description: 'Look up the MX records for any domain, with priorities, straight from public DNS.',
            inLanguage: 'en',
            isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
            breadcrumb: { '@id': `${MX_URL}#breadcrumb` },
        },
        {
            '@type': 'FAQPage',
            '@id': `${MX_URL}#faq`,
            inLanguage: 'en',
            isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
            mainEntity: MX_FAQ.map(({ q, a }) => ({
                '@type': 'Question',
                name: q,
                acceptedAnswer: { '@type': 'Answer', text: a },
            })),
        },
    ],
});

mkdirSync(join(DIST, 'mx-lookup'), { recursive: true });
writeFileSync(
    join(DIST, 'mx-lookup', 'index.html'),
    render({
        TITLE: 'MX Lookup: Check MX Records for Any Domain',
        DESCRIPTION:
            'Look up the MX records for any domain in seconds. See every mail exchanger with its priority, read straight from public DNS, plus the provider behind them.',
        CANONICAL: MX_URL,
        OG_TITLE: 'MX Lookup: Check MX Records for Any Domain',
        OG_DESCRIPTION: 'Enter a domain to see its MX records and priorities, read straight from public DNS.',
        JSON_LD: MX_LOOKUP_LD,
        BREADCRUMBS: breadcrumbHtml([{ name: 'Home', href: '/' }, { name: 'MX Lookup' }]),
        HERO_EYEBROW: 'MX lookup',
        HERO_TITLE: 'Check the <em>MX records</em> for any domain',
        HERO_LEDE:
            'Enter a domain or email address to look up its MX records over public DNS. You get every mail exchanger with its priority, and the service they point to.',
        TOOL_SECTION: toolSection('mx'),
        PROFILE_SECTION: '',
        CONTENT_SECTION: mxContentSection(),
    }),
);

// ---- 6c. Emit the email security tools -------------------------------------

// Shared with the sitemap: a tool page changes when its definition, the
// checkers behind it, or the template do.
const TOOLS_MODIFIED = gitLastModified('scripts/tools.ts', 'src', 'index.html');
const GUIDES_MODIFIED = gitLastModified('scripts/guides.ts', 'index.html', 'src/styles.css');

function relatedGuidesHtml(slugs: readonly string[]): string {
    const related = slugs.map((s) => GUIDES.find((g) => g.slug === s)).filter((g): g is Guide => !!g);
    if (related.length === 0) return '';
    return `
        <section class="card p-6 sm:p-8 flex flex-col gap-5">
            <div class="flex flex-col gap-1">
                <p class="eyebrow">Guides</p>
                <h2 class="display-name">Learn more</h2>
            </div>
            ${guideList(related)}
        </section>`;
}

for (const t of TOOLS) {
    const url = `${SITE_ORIGIN}${toolUrl(t.slug)}`;
    const ld = JSON.stringify({
        '@context': 'https://schema.org',
        '@graph': [
            PUBLISHER_LD,
            WEBSITE_LD,
            breadcrumbLd(url, [
                { name: 'Tools', url: `${SITE_ORIGIN}/tools/` },
                { name: t.name, url },
            ]),
            {
                '@type': 'WebApplication',
                '@id': `${url}#webapp`,
                name: t.name,
                url,
                applicationCategory: 'SecurityApplication',
                operatingSystem: 'Any',
                browserRequirements: 'Requires JavaScript',
                inLanguage: 'en',
                isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
                publisher: { '@id': `${SITE_ORIGIN}/#publisher` },
                description: t.description,
                offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
            },
            {
                '@type': 'WebPage',
                '@id': `${url}#webpage`,
                url,
                name: t.name,
                description: t.description,
                inLanguage: 'en',
                isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
                breadcrumb: { '@id': `${url}#breadcrumb` },
                mainEntity: { '@id': `${url}#webapp` },
            },
            faqLd(url, t.faq),
        ],
    });

    const dir = join(DIST, 'tools', t.slug);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
        join(dir, 'index.html'),
        render({
            TITLE: t.title,
            DESCRIPTION: t.description,
            CANONICAL: url,
            OG_TITLE: t.title,
            OG_DESCRIPTION: t.description,
            JSON_LD: ld,
            BREADCRUMBS: breadcrumbHtml([
                { name: 'Home', href: '/' },
                { name: 'Tools', href: '/tools/' },
                { name: t.name },
            ]),
            HERO_EYEBROW: escapeHtml(t.name),
            HERO_TITLE: t.heroTitle,
            HERO_LEDE: escapeHtml(t.heroLede),
            TOOL_SECTION: toolSection(t.key, t.placeholder),
            PROFILE_SECTION: '',
            CONTENT_SECTION: `
        <section class="card p-6 sm:p-8 flex flex-col gap-5">
            <div class="flex flex-col gap-1">
                <p class="eyebrow">Guide</p>
                <h2 class="display-name">${escapeHtml(t.guideHeading)}</h2>
            </div>
            <div class="guide-body">${t.guideHtml}</div>
        </section>
${faqSection(`${t.key}-faq-heading`, `${t.name.replace(/ Checker$/, '')}: common questions`, t.faq)}
${relatedGuidesHtml(t.guides)}`,
        }),
    );
}

// The tools index. No form: it is a directory of the checkers above.
const TOOLS_URL = `${SITE_ORIGIN}/tools/`;
mkdirSync(join(DIST, 'tools'), { recursive: true });
writeFileSync(
    join(DIST, 'tools', 'index.html'),
    render({
        TITLE: 'Email Security Tools: SPF, DMARC, MTA-STS, DANE and BIMI Checkers',
        DESCRIPTION:
            "Free browser-based checks for a domain's email security: MX lookup, SPF, DMARC (RFC 9989), MTA-STS, TLS-RPT, DNSSEC and DANE, and BIMI. No sign-up.",
        CANONICAL: TOOLS_URL,
        OG_TITLE: 'Email Security Tools',
        OG_DESCRIPTION: "Check how securely any domain's email is configured, straight from public DNS.",
        JSON_LD: JSON.stringify({
            '@context': 'https://schema.org',
            '@graph': [
                PUBLISHER_LD,
                WEBSITE_LD,
                breadcrumbLd(TOOLS_URL, [{ name: 'Tools', url: TOOLS_URL }]),
                {
                    '@type': 'CollectionPage',
                    '@id': `${TOOLS_URL}#webpage`,
                    url: TOOLS_URL,
                    name: 'Email Security Tools',
                    inLanguage: 'en',
                    isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
                    breadcrumb: { '@id': `${TOOLS_URL}#breadcrumb` },
                },
            ],
        }),
        BREADCRUMBS: breadcrumbHtml([{ name: 'Home', href: '/' }, { name: 'Tools' }]),
        HERO_EYEBROW: 'Email security tools',
        HERO_TITLE: 'How securely is a domain’s <em>email</em> configured?',
        HERO_LEDE:
            'Each check reads public DNS from your browser and explains what it finds. Nothing is stored, and there is nothing to sign up for.',
        TOOL_SECTION: '',
        PROFILE_SECTION: '',
        CONTENT_SECTION: `
        <section class="card p-6 sm:p-8 flex flex-col gap-5">
            ${toolCards()}
        </section>
        <section class="card p-6 sm:p-8 flex flex-col gap-4">
            <div class="flex flex-col gap-1">
                <p class="eyebrow">What a browser can and cannot check</p>
                <h2 class="display-name">Honest results</h2>
            </div>
            <p class="text-ink-muted text-[0.95rem]">SPF, DMARC, TLS-RPT, BIMI and the DNS halves of MTA-STS and DANE are public DNS records, and are checked in full. Some things are not visible from a web page: DKIM keys sit under selectors that cannot be listed, MTA-STS policy files and BIMI certificates are usually served without the headers a browser needs to read them, and a TLSA record can only be matched against a certificate over an SMTP connection. Those are marked <strong>Not verifiable</strong> rather than counted as passing.</p>
        </section>`,
    }),
);

// ---- 6d. Emit the guides ------------------------------------------------------

const GUIDES_URL = `${SITE_ORIGIN}/guides/`;
mkdirSync(join(DIST, 'guides'), { recursive: true });
writeFileSync(
    join(DIST, 'guides', 'index.html'),
    render({
        TITLE: 'Email Security Guides: SPF, DKIM, DMARC, MTA-STS and More',
        DESCRIPTION:
            'Practical guides to securing a domain’s email: SPF, DKIM and DMARC, the 2026 DMARC revision, MTA-STS and TLS-RPT, DKIM2, and locking down domains that send no mail.',
        CANONICAL: GUIDES_URL,
        OG_TITLE: 'Email Security Guides',
        OG_DESCRIPTION: 'Learn how to secure domain email, one standard at a time.',
        JSON_LD: JSON.stringify({
            '@context': 'https://schema.org',
            '@graph': [
                PUBLISHER_LD,
                WEBSITE_LD,
                breadcrumbLd(GUIDES_URL, [{ name: 'Guides', url: GUIDES_URL }]),
                {
                    '@type': 'CollectionPage',
                    '@id': `${GUIDES_URL}#webpage`,
                    url: GUIDES_URL,
                    name: 'Email Security Guides',
                    inLanguage: 'en',
                    isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
                    breadcrumb: { '@id': `${GUIDES_URL}#breadcrumb` },
                },
            ],
        }),
        BREADCRUMBS: breadcrumbHtml([{ name: 'Home', href: '/' }, { name: 'Guides' }]),
        HERO_EYEBROW: 'Guides',
        HERO_TITLE: 'Email <em>security</em> guides',
        HERO_LEDE: 'How to stop your domain being spoofed, and make sure mail to it arrives securely.',
        TOOL_SECTION: '',
        PROFILE_SECTION: '',
        CONTENT_SECTION: `
        <section class="card p-6 sm:p-8 flex flex-col gap-5">
            ${guideList(GUIDES)}
        </section>`,
    }),
);

for (const g of GUIDES) {
    const url = `${SITE_ORIGIN}${guideUrl(g.slug)}`;
    const dir = join(DIST, 'guides', g.slug);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
        join(dir, 'index.html'),
        render({
            TITLE: `${g.title} | Email Service Checker`,
            DESCRIPTION: g.description,
            CANONICAL: url,
            OG_TITLE: g.title,
            OG_DESCRIPTION: g.description,
            JSON_LD: JSON.stringify({
                '@context': 'https://schema.org',
                '@graph': [
                    PUBLISHER_LD,
                    WEBSITE_LD,
                    breadcrumbLd(url, [
                        { name: 'Guides', url: GUIDES_URL },
                        { name: g.title, url },
                    ]),
                    {
                        '@type': 'TechArticle',
                        '@id': `${url}#article`,
                        headline: g.title,
                        description: g.description,
                        url,
                        inLanguage: 'en',
                        dateModified: GUIDES_MODIFIED,
                        author: { '@id': `${SITE_ORIGIN}/#publisher` },
                        publisher: { '@id': `${SITE_ORIGIN}/#publisher` },
                        isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
                        mainEntityOfPage: url,
                        breadcrumb: { '@id': `${url}#breadcrumb` },
                    },
                ],
            }),
            BREADCRUMBS: breadcrumbHtml([
                { name: 'Home', href: '/' },
                { name: 'Guides', href: '/guides/' },
                { name: g.title },
            ]),
            HERO_EYEBROW: 'Guide',
            HERO_TITLE: escapeHtml(g.title),
            HERO_LEDE: escapeHtml(g.description),
            TOOL_SECTION: '',
            PROFILE_SECTION: '',
            CONTENT_SECTION: `
        <article class="card p-6 sm:p-8 flex flex-col gap-5">
            <div class="guide-body">${g.body}</div>
            <p class="pt-4 border-t border-crust"><a class="btn-primary inline-flex" href="${g.tool.href}">${escapeHtml(g.tool.label)}</a></p>
        </article>
        <section class="card p-6 sm:p-8 flex flex-col gap-5">
            <div class="flex flex-col gap-1">
                <p class="eyebrow">More guides</p>
            </div>
            ${guideList(GUIDES.filter((o) => o.slug !== g.slug))}
        </section>`,
        }),
    );
}

// ---- 7. Sitemap + robots --------------------------------------------------

// Provider pages are generated wholesale from src/providers.ts and the shared
// template, so their content changes when one of those is committed. The
// homepage additionally carries the FAQ, which lives in this script.
const PROVIDERS_MODIFIED = gitLastModified('src/providers.ts', 'index.html', 'src/styles.css');
// A provider page's own lastmod follows its content only: the provider table
// and its profile. Folding in index.html and styles.css, as the index above
// does, stamped all 160-odd provider pages with the same date whenever the
// shared shell or a colour changed, so the sitemap could not tell Google which
// pages had actually been rewritten.
const PROVIDER_TABLE_MODIFIED = gitLastModified('src/providers.ts');
const providerModified = (slug: string): string =>
    PROFILES.has(slug)
        ? [PROVIDER_TABLE_MODIFIED, gitLastModified(`data/provider-profiles/${slug}.json`)].sort().at(-1)!
        : PROVIDER_TABLE_MODIFIED;
const HOMEPAGE_MODIFIED = gitLastModified(
    'src/providers.ts',
    'index.html',
    'src/styles.css',
    'scripts/build.ts',
);

const sitemapUrls = [
    { loc: `${SITE_ORIGIN}/`, priority: '1.0', change: 'weekly', lastmod: HOMEPAGE_MODIFIED },
    { loc: MX_URL, priority: '0.9', change: 'monthly', lastmod: HOMEPAGE_MODIFIED },
    { loc: TOOLS_URL, priority: '0.8', change: 'monthly', lastmod: TOOLS_MODIFIED },
    ...TOOLS.map((t) => ({
        loc: `${SITE_ORIGIN}${toolUrl(t.slug)}`,
        priority: '0.9',
        change: 'monthly',
        lastmod: TOOLS_MODIFIED,
    })),
    { loc: GUIDES_URL, priority: '0.7', change: 'monthly', lastmod: GUIDES_MODIFIED },
    ...GUIDES.map((g) => ({
        loc: `${SITE_ORIGIN}${guideUrl(g.slug)}`,
        priority: '0.7',
        change: 'monthly',
        lastmod: GUIDES_MODIFIED,
    })),
    { loc: PROVIDERS_URL, priority: '0.7', change: 'monthly', lastmod: PROVIDERS_MODIFIED },
    // noindex pages stay out: listing a URL in the sitemap asks for it to be indexed.
    ...PROVIDERS.filter((p) => !PROFILES.get(providerSlug(p))?.noindex).map((p) => ({
        loc: `${SITE_ORIGIN}/provider/${providerSlug(p)}/`,
        priority: '0.7',
        change: 'monthly',
        lastmod: providerModified(providerSlug(p)),
    })),
];

writeFileSync(
    join(DIST, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapUrls
    .map(
        (u) => `    <url>
        <loc>${u.loc}</loc>
        <lastmod>${u.lastmod}</lastmod>
        <changefreq>${u.change}</changefreq>
        <priority>${u.priority}</priority>
    </url>`,
    )
    .join('\n')}
</urlset>
`,
);

writeFileSync(
    join(DIST, 'robots.txt'),
    `User-agent: *
Allow: /

Sitemap: ${SITE_ORIGIN}/sitemap.xml
`,
);

// llms.txt — https://llmstxt.org/. Generated from the same PROVIDERS array as
// the pages and the sitemap, so it cannot claim a provider the site does not
// actually have a page for.
const providersByCategory = new Map<Provider['category'], Provider[]>();
for (const p of PROVIDERS) {
    const list = providersByCategory.get(p.category) ?? [];
    list.push(p);
    providersByCategory.set(p.category, list);
}

writeFileSync(
    join(DIST, 'llms.txt'),
    `# Email Service Checker

> Identifies which email provider, security gateway, or forwarder handles a
> domain's mail by reading its public MX records, and checks how securely it
> is configured: SPF, DMARC, MTA-STS, TLS-RPT, DANE and BIMI. No sign-in, no
> data stored — everything runs in the browser against public DNS.

Enter any domain or email address and the checker resolves its MX records and
matches them against ${PROVIDERS.length} known services. It also flags domains that appear in the
open free-mailbox (${datasetCounts.free.toLocaleString('en-US')} domains) and disposable-mailbox
(${datasetCounts.disposable.toLocaleString('en-US')} domains) datasets.

## Pages

- [Home — email domain checker](${SITE_ORIGIN}/): the checker itself. Enter a domain or email address to see which provider handles its mail, whether it is a free or disposable mailbox domain, and whether it can receive email, plus answers to common questions about finding a domain's email provider.
- [All providers](${PROVIDERS_URL}): every service the checker recognises, grouped by category.
- [MX lookup](${MX_URL}): the same lookup read records-first, listing every mail exchanger with its priority and checking that each can receive mail, plus answers to common questions about MX records.

## Email security tools

Each runs in the browser against public DNS. What a browser cannot see (DKIM keys without a selector, MTA-STS policy files and BIMI certificates served without CORS, TLSA matches over SMTP) is reported as not verifiable rather than passed.

- [All tools](${TOOLS_URL}): index of the checkers below.
${TOOLS.map((t) => `- [${t.name}](${SITE_ORIGIN}${toolUrl(t.slug)}): ${t.summary}`).join('\n')}

## Guides

- [All guides](${GUIDES_URL}): index of the guides below.
${GUIDES.map((g) => `- [${g.title}](${SITE_ORIGIN}${guideUrl(g.slug)}): ${g.description}`).join('\n')}
${[...providersByCategory.entries()]
    .map(
        ([category, list]) => `
## ${CATEGORY_LABEL[category]} (${list.length})

${CATEGORY_DESCRIPTION[category]}

${list.map((p) => `- [${p.name}](${SITE_ORIGIN}/provider/${providerSlug(p)}/): how to tell whether a domain's mail runs through ${p.name}, and the MX hostnames that identify it.`).join('\n')}`,
    )
    .join('\n')}
`,
);

// ---- 8. Stats + dev server ------------------------------------------------

const total = readdirSync(DIST, { recursive: true })
    .map((f) => {
        try {
            return statSync(join(DIST, f as string)).size;
        } catch {
            return 0;
        }
    })
    .reduce((a, b) => a + b, 0);

console.log(
    `Built ${(total / 1024).toFixed(1)} kB — ${PROVIDERS.length} provider pages + MX lookup + ${TOOLS.length} tools + ${GUIDES.length} guides + sitemap → ${DIST}`,
);

if (serve) {
    const port = Number(process.env.PORT ?? 3000);
    Bun.serve({
        port,
        async fetch(req) {
            const url = new URL(req.url);
            let path = url.pathname;
            if (path.endsWith('/')) path += 'index.html';
            const file = Bun.file(join(DIST, path));
            if (await file.exists()) return new Response(file);
            // Fallback: serve homepage with 404 status for unknown paths
            return new Response(Bun.file(join(DIST, 'index.html')), { status: 404 });
        },
    });
    console.log(`Serving at http://localhost:${port}`);
}
