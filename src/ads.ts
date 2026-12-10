/**
 * Impression and click reporting for the house ad (scripts/ads.ts).
 *
 * The UTM parameters on each link tell the product's own analytics where a
 * visit came from; this tells this site's analytics how often each creative
 * was actually seen and clicked, using GA4's recommended promotion events so
 * they land in the standard promotion reports.
 *
 * The slot, its rotation and its markup are all build-time. This only reads
 * the creative that the inline rotation script left in place.
 */

type Track = (event: string, params: Record<string, unknown>) => void;

/** The GA4 `items` entry for a creative. */
export function promotionItem(link: HTMLAnchorElement, page: string): Record<string, string> {
    return {
        promotion_id: link.dataset.adProduct ?? '',
        promotion_name: 'esc-house-ads',
        creative_name: link.dataset.adId ?? '',
        creative_slot: 'house-ad',
        location_id: page,
    };
}

export function initHouseAd(track: Track, doc: Document = document): void {
    const slot = doc.getElementById('house-ad');
    const link = slot?.querySelector<HTMLAnchorElement>('a.house-ad-link');
    if (!slot || !link) return;
    const items = () => [promotionItem(link, doc.location.pathname)];

    // An impression is the ad on screen, not the page loading: the slot sits
    // below the content, and counting it on load would overstate every view.
    if ('IntersectionObserver' in window) {
        const io = new IntersectionObserver(
            (entries) => {
                if (entries.some((e) => e.isIntersecting)) {
                    io.disconnect();
                    track('view_promotion', { items: items() });
                }
            },
            { threshold: 0.5 },
        );
        io.observe(link);
    }

    link.addEventListener('click', () => track('select_promotion', { items: items() }));
}
