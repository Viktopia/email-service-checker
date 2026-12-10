/**
 * House ads: cross-promotion for other Viktopia Studio products.
 *
 * There is no ad server. The creatives below are rendered into every page at
 * build time as plain HTML, CSS and inline SVG, so an ad costs no extra
 * request, no image decode and no third-party script. Rotation is round robin
 * per visitor, done by a few bytes of inline script (see `ROTATE_SCRIPT`).
 *
 * Three things keep this on the right side of Google's policies:
 *
 *   1. Disclosure. The slot is labelled "Ad" on the page, sits in an
 *      <aside aria-label="Advertisement">, and says who it is from.
 *   2. Link attributes. Every outbound link is rel="sponsored", which is what
 *      Google asks for on advertising links so they pass no ranking signal.
 *   3. Structured data. Each page's JSON-LD graph gets a WPAdBlock node
 *      (schema.org's type for "an advertising section of the page") pointing
 *      at the slot by CSS selector, with Viktopia Studio as the sponsor.
 *
 * The slot is also wrapped in data-nosnippet, so ad copy cannot end up as the
 * search snippet for a provider or tool page.
 *
 * Every link carries UTM parameters (`adHref`), so the products' own
 * analytics can attribute the visit; the site's own GA records impressions
 * and clicks as view_promotion / select_promotion (src/ads.ts).
 */

export const AD_SLOT_ID = 'house-ad';

/** One brand per product. Its colour is a token in src/styles.css. */
export interface AdProduct {
    /** Used in class names, utm_campaign and GA's promotion_id. */
    readonly key: string;
    readonly name: string;
    readonly url: string;
    /** Inline SVG mark, drawn in currentColor so it follows the theme. */
    readonly mark: string;
}

export interface AdCreative {
    /** Unique; becomes utm_content and GA's creative_name. */
    readonly id: string;
    readonly product: AdProduct;
    readonly headline: string;
    readonly body: string;
    readonly cta: string;
}

/** Stacked bars: the sbomify mark, simplified to a few rects. */
const SBOMIFY_MARK = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="12" fill="currentColor"/><g fill="var(--color-ad-mark-ink)"><rect x="5.5" y="6.5" width="3.5" height="2" rx="1"/><rect x="10" y="6.5" width="8.5" height="2" rx="1"/><rect x="5.5" y="9.75" width="7" height="2" rx="1"/><rect x="5.5" y="13" width="9" height="2" rx="1"/><rect x="9.5" y="16.25" width="9" height="2" rx="1"/></g></svg>`;

/** A bell: notipus sends notifications. */
const NOTIPUS_MARK = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="12" fill="currentColor"/><path fill="var(--color-ad-mark-ink)" d="M12 5.5a4.5 4.5 0 0 0-4.5 4.5v2.6l-1.3 2.2a.6.6 0 0 0 .5.9h10.6a.6.6 0 0 0 .5-.9l-1.3-2.2V10A4.5 4.5 0 0 0 12 5.5Zm-1.9 11h3.8a1.9 1.9 0 0 1-3.8 0Z"/></svg>`;

export const PRODUCTS = {
    sbomify: {
        key: 'sbomify',
        name: 'sbomify',
        url: 'https://sbomify.com/',
        mark: SBOMIFY_MARK,
    },
    notipus: {
        key: 'notipus',
        name: 'Notipus',
        url: 'https://notipus.com/',
        mark: NOTIPUS_MARK,
    },
} as const satisfies Record<string, AdProduct>;

/**
 * The rotation, in order. Interleaved by product so consecutive page views
 * alternate between properties rather than showing one product twice.
 * Keep the copy to roughly the same length: every creative shares one slot,
 * and the slot has a fixed minimum height so a swap never shifts layout.
 *
 * Claims must be things the product actually does — check its README.
 */
export const CREATIVES: readonly AdCreative[] = [
    {
        id: 'sbomify-sbom-hub',
        product: PRODUCTS.sbomify,
        headline: 'Every SBOM you ship, in one place',
        body: 'Generate SBOMs in CI, check them against NTIA, CISA and BSI TR-03183 (EU CRA), and share them with customers.',
        cta: 'Try sbomify',
    },
    {
        id: 'notipus-failed-payments',
        product: PRODUCTS.notipus,
        headline: 'Hear about failed payments instantly',
        body: 'Notipus alerts your sales and CS teams in Slack, Teams or Telegram the moment a customer’s payment fails.',
        cta: 'Alert your team',
    },
    {
        id: 'sbomify-compliance',
        product: PRODUCTS.sbomify,
        headline: 'Supply-chain compliance, minus the busywork',
        body: 'Upload CycloneDX or SPDX SBOMs, scan them for vulnerabilities, and share them publicly or privately.',
        cta: 'Try sbomify',
    },
    {
        id: 'notipus-new-customers',
        product: PRODUCTS.notipus,
        headline: 'Know every new customer the moment they sign up',
        body: 'Notipus gives sales and CS instant context on each new sign-up: company, contact, role, and disposable-email flag.',
        cta: 'Alert your team',
    },
];

export const UTM = {
    source: 'emailservicechecker.com',
    // GA4's default channel grouping files medium=display under "Display",
    // which keeps house-ad traffic separate from organic referrals.
    medium: 'display',
    campaign: 'esc-house-ads',
} as const;

/** The creative's destination, tagged so the product's analytics can attribute it. */
export function adHref(c: AdCreative): string {
    const url = new URL(c.product.url);
    url.searchParams.set('utm_source', UTM.source);
    url.searchParams.set('utm_medium', UTM.medium);
    url.searchParams.set('utm_campaign', UTM.campaign);
    url.searchParams.set('utm_content', c.id);
    return url.toString();
}

function escapeHtml(s: string): string {
    return s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** One creative: a single link, so the whole card is the click target. */
export function creativeHtml(c: AdCreative, index: number): string {
    return `<a class="house-ad-link ad-${c.product.key}" href="${escapeHtml(adHref(c))}" target="_blank" rel="sponsored noopener" data-ad-index="${index}" data-ad-id="${c.id}" data-ad-product="${c.product.key}"><span class="house-ad-mark">${c.product.mark}</span><span class="house-ad-copy"><span class="house-ad-headline">${escapeHtml(c.headline)}</span><span class="house-ad-body">${escapeHtml(c.body)}</span></span><span class="house-ad-cta">${escapeHtml(c.cta)} <span aria-hidden="true">→</span></span></a>`;
}

/**
 * The creative a page shows before any script runs, and the one crawlers and
 * no-JS visitors see. Spread across pages by path so each product gets a fair
 * share of them; FNV-1a, which is all a stable spread needs.
 */
export function defaultCreativeIndex(path: string, count = CREATIVES.length): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < path.length; i++) {
        h ^= path.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0) % count;
}

/** localStorage key holding the visitor's next position in the rotation. */
export const ROTATION_KEY = 'esc-ad-next';

/**
 * Round robin per visitor. Runs inline, straight after the slot, so a swap
 * lands before first paint. The first page a visitor sees keeps its build-time
 * creative; every page after that shows the next one in CREATIVES. The other
 * creatives live in a <template>, which is inert: never rendered, never
 * fetched, never read as page content.
 *
 * Private browsing and blocked storage throw on localStorage; the catch leaves
 * the build-time creative in place.
 */
export const ROTATE_SCRIPT = `(function(){try{var s=document.getElementById('${AD_SLOT_ID}'),t=s.querySelector('template'),a=s.querySelector('a'),n=t.content.children.length,d=+a.dataset.adIndex,k='${ROTATION_KEY}',v=localStorage.getItem(k),i=v===null?d:+v%n;if(!(i>=0))i=d;if(i!==d)a.replaceWith(t.content.children[i].cloneNode(true));localStorage.setItem(k,String((i+1)%n))}catch(e){}})();`;

/** The whole slot: label, the build-time creative, and the rest of the rotation. */
export function adSlotHtml(path: string): string {
    const d = defaultCreativeIndex(path);
    return `
            <aside id="${AD_SLOT_ID}" class="house-ad" aria-label="Advertisement" data-nosnippet>
                <p class="house-ad-label"><span class="house-ad-tag">Ad</span> From Viktopia Studio, the makers of this site</p>
                ${creativeHtml(CREATIVES[d]!, d)}
                <template>${CREATIVES.map(creativeHtml).join('')}</template>
                <script>${ROTATE_SCRIPT}</script>
            </aside>`;
}

/**
 * Declares the slot as advertising in the page's structured data. Appended to
 * the page's @graph rather than emitted as a second JSON-LD block, so there is
 * still exactly one graph per page.
 */
export function adBlockLd(canonical: string): Record<string, unknown> {
    return {
        '@type': 'WPAdBlock',
        '@id': `${canonical}#${AD_SLOT_ID}`,
        name: 'Advertisement',
        description: 'House advertising for other Viktopia Studio products.',
        cssSelector: `#${AD_SLOT_ID}`,
        sponsor: {
            '@type': 'Organization',
            name: 'Viktopia Studio',
            url: 'https://studio.viktopia.io/',
        },
    };
}

/** Adds the WPAdBlock node to a serialised JSON-LD document. */
export function withAdBlockLd(jsonLd: string, canonical: string): string {
    const doc = JSON.parse(jsonLd) as { '@graph'?: unknown[] };
    if (!Array.isArray(doc['@graph']))
        throw new Error(`JSON-LD for ${canonical} has no @graph to add the ad to`);
    doc['@graph'].push(adBlockLd(canonical));
    return JSON.stringify(doc);
}
