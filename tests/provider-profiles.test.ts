import { describe, expect, test } from 'bun:test';
import { PROFILES, parseProfile } from '../scripts/provider-profiles.ts';
import { PROVIDERS, providerSlug } from '../src/providers.ts';

const valid = {
    slug: 'example',
    summary: ['One.', 'Two.'],
    facts: [{ label: 'Operator', value: 'Example Ltd' }],
    mx: { context: 'What customers publish.', records: [{ priority: 10, host: 'mx.example.net' }] },
    spf: 'include:spf.example.net',
    dkim: null,
    setupDocs: 'https://example.net/dns',
    notes: [],
    faq: [{ q: 'Q?', a: 'A.' }],
    sources: ['https://example.net/dns'],
};

describe('parseProfile', () => {
    test('accepts a complete profile', () => {
        expect(parseProfile('example.json', valid).slug).toBe('example');
    });

    test('accepts a bare noindex marker', () => {
        expect(parseProfile('example.json', { slug: 'example', noindex: true }).noindex).toBe(true);
    });

    test('rejects a slug that does not match the file name', () => {
        expect(() => parseProfile('other.json', valid)).toThrow(/does not match/);
    });

    test.each([
        ['summary', { summary: [] }],
        ['faq', { faq: [] }],
        ['sources', { sources: ['not a url'] }],
        ['mx', { mx: { context: 'x', records: [] } }],
        ['setupDocs', { setupDocs: 'example.net' }],
    ])('rejects a bad %s', (_field, over) => {
        expect(() => parseProfile('example.json', { ...valid, ...over })).toThrow();
    });
});

describe('committed profiles', () => {
    const slugs = new Set(PROVIDERS.map(providerSlug));

    test('every profile belongs to a provider', () => {
        for (const slug of PROFILES.keys()) expect(slugs.has(slug)).toBe(true);
    });

    // A profile exists to give the page something no other page has. A summary
    // that only swaps in the provider's name would defeat the point.
    test('no two profiles share a summary paragraph', () => {
        const seen = new Map<string, string>();
        for (const p of PROFILES.values()) {
            for (const para of p.summary) {
                const key = para.replaceAll(/\s+/g, ' ').trim().toLowerCase();
                expect(seen.get(key) ?? p.slug).toBe(p.slug);
                seen.set(key, p.slug);
            }
        }
    });
});
