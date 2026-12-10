import { describe, expect, test } from 'bun:test';
import {
    AD_SLOT_ID,
    adHref,
    adSlotHtml,
    CREATIVES,
    creativeHtml,
    defaultCreativeIndex,
    PRODUCTS,
    ROTATE_SCRIPT,
    ROTATION_KEY,
    withAdBlockLd,
} from '../scripts/ads.ts';

describe('creatives', () => {
    test('ids are unique', () => {
        const ids = CREATIVES.map((c) => c.id);
        expect(new Set(ids).size).toBe(ids.length);
    });

    test('every product is in the rotation', () => {
        for (const p of Object.values(PRODUCTS)) {
            expect(CREATIVES.some((c) => c.product.key === p.key)).toBe(true);
        }
    });

    test('the rotation alternates products, including when it wraps', () => {
        CREATIVES.forEach((c, i) => {
            const next = CREATIVES[(i + 1) % CREATIVES.length]!;
            expect(next.product.key).not.toBe(c.product.key);
        });
    });

    // One slot, fixed minimum height: an outlier would wrap to more lines and
    // move the page when it is swapped in.
    test('copy stays short enough to share the slot', () => {
        for (const c of CREATIVES) {
            expect(c.headline.length).toBeLessThanOrEqual(48);
            expect(c.body.length).toBeLessThanOrEqual(120);
        }
    });
});

describe('UTM tagging', () => {
    test.each(CREATIVES.map((c) => [c.id, c] as const))('%s links to its product with UTM', (_, c) => {
        const url = new URL(adHref(c));
        expect(url.protocol).toBe('https:');
        expect(url.origin).toBe(new URL(c.product.url).origin);
        expect(url.searchParams.get('utm_source')).toBe('emailservicechecker.com');
        expect(url.searchParams.get('utm_medium')).toBe('display');
        expect(url.searchParams.get('utm_campaign')).toBe('esc-house-ads');
        expect(url.searchParams.get('utm_content')).toBe(c.id);
    });
});

describe('markup', () => {
    test('links are declared as sponsored', () => {
        for (const [i, c] of CREATIVES.entries()) {
            const html = creativeHtml(c, i);
            expect(html).toContain('rel="sponsored noopener"');
            expect(html).toContain(`data-ad-index="${i}"`);
            // The & between UTM parameters is escaped in the attribute.
            expect(html).toContain('&amp;utm_medium=display');
        }
    });

    test('the slot is labelled as an ad and kept out of snippets', () => {
        const html = adSlotHtml('/');
        expect(html).toContain(`id="${AD_SLOT_ID}"`);
        expect(html).toContain('aria-label="Advertisement"');
        expect(html).toContain('data-nosnippet');
        expect(html).toMatch(/<span class="house-ad-tag">Ad<\/span>/);
    });

    test('the slot shows its default creative and carries the whole rotation', () => {
        const path = '/provider/google-workspace/';
        const html = adSlotHtml(path);
        const [visible, template] = html.split('<template>');
        const d = defaultCreativeIndex(path);
        expect(visible).toContain(`data-ad-id="${CREATIVES[d]!.id}"`);
        expect(visible!.match(/class="house-ad-link/g)).toHaveLength(1);
        expect(template!.match(/class="house-ad-link/g)).toHaveLength(CREATIVES.length);
    });

    test('defaults spread across every creative', () => {
        const paths = Array.from({ length: 200 }, (_, i) => `/provider/p${i}/`);
        const seen = new Set(paths.map((p) => defaultCreativeIndex(p)));
        expect(seen.size).toBe(CREATIVES.length);
        expect(defaultCreativeIndex('/')).toBe(defaultCreativeIndex('/'));
    });
});

describe('structured data', () => {
    test('adds a WPAdBlock to the page graph', () => {
        const ld = withAdBlockLd(
            JSON.stringify({ '@context': 'https://schema.org', '@graph': [] }),
            'https://x.test/a/',
        );
        const node = JSON.parse(ld)['@graph'][0];
        expect(node['@type']).toBe('WPAdBlock');
        expect(node['@id']).toBe(`https://x.test/a/#${AD_SLOT_ID}`);
        expect(node.cssSelector).toBe(`#${AD_SLOT_ID}`);
        expect(node.sponsor.name).toBe('Viktopia Studio');
    });

    test('refuses a document without a graph', () => {
        expect(() => withAdBlockLd('{"@type":"WebPage"}', 'https://x.test/')).toThrow();
    });
});

/**
 * Runs the inline rotation script against just enough DOM to exercise it.
 * Returns the creative index left showing.
 */
function rotate(store: Map<string, string> | null, defaultIndex: number, n = CREATIVES.length): number {
    let shown = defaultIndex;
    const children = Array.from({ length: n }, (_, i) => ({ cloneNode: () => ({ index: i }) }));
    const anchor = {
        dataset: { adIndex: String(defaultIndex) },
        replaceWith: (node: { index: number }) => {
            shown = node.index;
        },
    };
    const slot = {
        querySelector: (sel: string) => (sel === 'template' ? { content: { children } } : anchor),
    };
    const document = { getElementById: (id: string) => (id === AD_SLOT_ID ? slot : null) };
    const localStorage = store
        ? {
              getItem: (k: string) => store.get(k) ?? null,
              setItem: (k: string, v: string) => store.set(k, v),
          }
        : {
              getItem: () => {
                  throw new Error('SecurityError');
              },
              setItem: () => {
                  throw new Error('SecurityError');
              },
          };
    new Function('document', 'localStorage', ROTATE_SCRIPT)(document, localStorage);
    return shown;
}

describe('round robin', () => {
    test('a first visit keeps the build-time creative', () => {
        const store = new Map<string, string>();
        expect(rotate(store, 2)).toBe(2);
        expect(store.get(ROTATION_KEY)).toBe(String(3 % CREATIVES.length));
    });

    test('later pages step through every creative in order, whatever their default', () => {
        const store = new Map<string, string>();
        const shown = [
            rotate(store, 1),
            rotate(store, 0),
            rotate(store, 3),
            rotate(store, 1),
            rotate(store, 2),
        ];
        const n = CREATIVES.length;
        expect(shown).toEqual([1, 2, 3, 4, 5].map((i) => i % n));
    });

    test('a stale counter from a longer rotation wraps', () => {
        const store = new Map([[ROTATION_KEY, '41']]);
        expect(rotate(store, 0)).toBe(41 % CREATIVES.length);
    });

    test('a corrupt counter falls back to the default', () => {
        const store = new Map([[ROTATION_KEY, 'junk']]);
        expect(rotate(store, 1)).toBe(1);
    });

    test('blocked storage leaves the default in place', () => {
        expect(rotate(null, 3)).toBe(3);
    });
});
