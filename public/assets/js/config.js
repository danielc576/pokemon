/*
 * Site configuration — the ONLY file you edit to turn on analytics and ads.
 * Empty values are safe: the matching feature simply stays off.
 *
 * Go-live checklist (see README.md):
 *  1. analytics.gtmId      -> "GTM-XXXXXXX" Google Tag Manager container (GA4 is configured inside it), or
 *     analytics.ga4Id      -> "G-XXXXXXXXXX" to load GA4 directly without Tag Manager. If both are set, GTM wins.
 *  2. ads.client           -> "ca-pub-XXXXXXXXXXXXXXXX" from AdSense
 *     also put it in: the <meta name="google-adsense-account"> tags and public/ads.txt
 *  3. ads.slots.*          -> numeric ad-unit IDs from AdSense > Ads > By ad unit
 *  4. consent.mode         -> 'google-cmp' once the AdSense "European regulations" message is published
 */
window.SITE_CONFIG = {
  siteName: 'PokyVault',
  // Absolute production URL, e.g. 'https://pokyvault.xyz'. Used for share links.
  siteUrl: 'https://pokyvault.xyz',

  analytics: {
    gtmId: 'GTM-N2TJBKLL', // Google Tag Manager container; add the GA4 tags inside it (README "Analytics")
    ga4Id: '' // 'G-XXXXXXXXXX': only used when gtmId is empty
  },

  ads: {
    enabled: true,
    client: '', // 'ca-pub-XXXXXXXXXXXXXXXX'
    autoAds: false, // true = let AdSense Auto ads place units (configure in the AdSense dashboard)
    slots: {
      inGrid: '', // in-feed tile between card rows
      footer: '', // below the grid
      cardPage: '' // on each generated /card/<id>/ page
    }
  },

  consent: {
    // 'builtin'    -> our lightweight banner (analytics consent) for visitors in Europe
    // 'google-cmp' -> Google's certified CMP from AdSense "Privacy & messaging" handles it (required for EEA ads)
    // 'none'       -> no banner (only if you have no EU/UK traffic)
    mode: 'builtin',
    bannerEverywhere: false // true = show the built-in banner to every visitor, not only Europe
  }
};
