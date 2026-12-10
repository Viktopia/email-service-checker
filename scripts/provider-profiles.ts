/**
 * Hand-researched provider profiles, rendered onto /provider/<slug>/.
 *
 * One JSON file per provider under data/provider-profiles/<slug>.json. They
 * live outside src/ on purpose: src/providers.ts ships in the browser bundle
 * (identify.ts and render.ts import it), and this prose would only bloat
 * main.js for every visitor. The build is the only consumer.
 *
 * Without a profile a provider page carries one templated sentence and the
 * category boilerplate shared with every other page in its category, which
 * is not enough for search engines to index it. Every fact in a profile is
 * meant to be checkable: `sources` lists where it came from, and MX/SPF
 * values were confirmed against live DNS when the profile was written.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ProviderProfile {
    slug: string;
    /** Two short paragraphs. `backticks` render as code. */
    summary: string[];
    facts: Array<{ label: string; value: string }>;
    mx: { context: string; records: Array<{ priority?: number | null; host: string }> } | null;
    spf: string | null;
    dkim: string | null;
    setupDocs: string | null;
    notes: string[];
    faq: Array<{ q: string; a: string }>;
    sources: string[];
    /**
     * Keep the page out of the index: there is not enough to say about the
     * service to make a page worth ranking. It still renders, still links,
     * and is still reachable from lookups.
     */
    noindex?: boolean;
}

const DIR = new URL('../data/provider-profiles/', import.meta.url).pathname;

function fail(file: string, msg: string): never {
    throw new Error(`data/provider-profiles/${file}: ${msg}`);
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const field = (v: unknown, k: string): unknown =>
    v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
const isUrl = (v: unknown): v is string => isStr(v) && /^https?:\/\/\S+$/.test(v);

/** Throws on the first malformed field, naming the file, so a bad profile fails the build. */
export function parseProfile(file: string, raw: unknown): ProviderProfile {
    if (!raw || typeof raw !== 'object') fail(file, 'not an object');
    const p = raw as Record<string, unknown>;
    if (`${p.slug}.json` !== file) fail(file, `slug "${String(p.slug)}" does not match the file name`);
    if (p.noindex === true) {
        return {
            slug: p.slug as string,
            summary: [],
            facts: [],
            mx: null,
            spf: null,
            dkim: null,
            setupDocs: null,
            notes: [],
            faq: [],
            sources: [],
            noindex: true,
        };
    }
    if (!Array.isArray(p.summary) || p.summary.length === 0 || !p.summary.every(isStr))
        fail(file, 'summary must be a non-empty array of paragraphs');
    const facts = (p.facts ?? []) as unknown[];
    if (!Array.isArray(facts) || !facts.every((f) => isStr(field(f, 'label')) && isStr(field(f, 'value'))))
        fail(file, 'facts must be {label, value} pairs');
    if (p.mx !== null && p.mx !== undefined) {
        const mx = p.mx as Record<string, unknown>;
        if (!isStr(mx.context)) fail(file, 'mx.context is required');
        if (
            !Array.isArray(mx.records) ||
            mx.records.length === 0 ||
            !mx.records.every((r) => isStr(field(r, 'host')))
        )
            fail(file, 'mx.records must list at least one host');
    }
    for (const k of ['spf', 'dkim'] as const)
        if (p[k] !== null && p[k] !== undefined && !isStr(p[k])) fail(file, `${k} must be a string or null`);
    if (p.setupDocs !== null && p.setupDocs !== undefined && !isUrl(p.setupDocs))
        fail(file, 'setupDocs must be a URL or null');
    if (!Array.isArray(p.notes ?? []) || !((p.notes ?? []) as unknown[]).every(isStr))
        fail(file, 'notes must be strings');
    if (
        !Array.isArray(p.faq) ||
        p.faq.length === 0 ||
        !p.faq.every((f) => isStr(field(f, 'q')) && isStr(field(f, 'a')))
    )
        fail(file, 'faq must list at least one {q, a}');
    if (!Array.isArray(p.sources) || p.sources.length === 0 || !p.sources.every(isUrl))
        fail(file, 'sources must list at least one URL');
    return {
        slug: p.slug as string,
        summary: p.summary as string[],
        facts: facts as ProviderProfile['facts'],
        mx: (p.mx ?? null) as ProviderProfile['mx'],
        spf: (p.spf ?? null) as string | null,
        dkim: (p.dkim ?? null) as string | null,
        setupDocs: (p.setupDocs ?? null) as string | null,
        notes: (p.notes ?? []) as string[],
        faq: p.faq as ProviderProfile['faq'],
        sources: p.sources as string[],
    };
}

export function loadProfiles(dir = DIR): Map<string, ProviderProfile> {
    const out = new Map<string, ProviderProfile>();
    if (!existsSync(dir)) return out;
    for (const file of readdirSync(dir).sort()) {
        if (!file.endsWith('.json')) continue;
        const profile = parseProfile(file, JSON.parse(readFileSync(join(dir, file), 'utf8')));
        out.set(profile.slug, profile);
    }
    return out;
}

export const PROFILES = loadProfiles();
