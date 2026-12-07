/*
 * monetize.js — Consent Mode v2 + Google Analytics 4 / Google Tag Manager + Google AdSense for static sites.
 * Zero dependencies. Reads window.SITE_CONFIG (config.js must load first, both with `defer`).
 *
 * Analytics, pick one in config.js:
 *   analytics.ga4Id  'G-…'   -> loads gtag.js directly, events sent with gtag('event').
 *   analytics.gtmId  'GTM-…' -> loads the Tag Manager container instead; events are pushed to the dataLayer as
 *                               { event: name, ...params } for a GA4 Event tag to forward (see README).
 *   If both are set, GTM wins and ga4Id is ignored (configure GA4 inside the container) to avoid double counting.
 *   Either way the consent defaults below are in the dataLayer before any Google tag loads.
 *   The CSP allows only script files from Google hosts: GTM "Custom HTML" tags and custom JS variables won't run.
 *
 * Public API (window.Site):
 *   Site.track(name, params)   -> analytics event (safe no-op when analytics is off)
 *   Site.renderAds(root?)      -> fill <div class="ad-slot" data-ad="slotKey"> elements lazily
 *   Site.openConsent()         -> reopen the consent choice (wire to a "Cookie settings" link)
 *   Site.adsEnabled            -> boolean
 *
 * Debug: add ?ads=debug to the URL to see placeholder boxes where ads will render.
 */
(function () {
  'use strict';

  var cfg = window.SITE_CONFIG || {};
  var analyticsCfg = cfg.analytics || {};
  var adsCfg = cfg.ads || {};
  var consentCfg = cfg.consent || {};

  var STORAGE_KEY = 'site-consent-v1';
  var GA_RE = /^G-[A-Z0-9]{4,20}$/;
  var GTM_RE = /^GTM-[A-Z0-9]{4,12}$/;
  var PUB_RE = /^ca-pub-\d{10,20}$/;
  var SLOT_RE = /^\d{6,20}$/;
  // EEA + UK + Switzerland: consent required before ad/analytics storage.
  var CONSENT_REGIONS = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU',
    'IS', 'IE', 'IT', 'LV', 'LI', 'LT', 'LU', 'MT', 'NL', 'NO', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES',
    'SE', 'GB', 'CH'];

  var script = document.currentScript;
  var ROOT = script ? new URL('../../', script.src) : new URL('./', location.href);
  var debugAds = /[?&]ads=debug\b/.test(location.search);
  var gpc = navigator.globalPrivacyControl === true;

  // ---- gtag + consent defaults (must run before any Google tag loads) ----
  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }
  if (typeof window.gtag !== 'function') window.gtag = gtag;

  window.gtag('consent', 'default', {
    ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied',
    analytics_storage: 'denied', wait_for_update: 500, region: CONSENT_REGIONS
  });
  window.gtag('consent', 'default', {
    ad_storage: 'granted',
    ad_user_data: gpc ? 'denied' : 'granted',
    ad_personalization: gpc ? 'denied' : 'granted',
    analytics_storage: 'granted'
  });
  window.gtag('set', 'ads_data_redaction', true);

  function readChoice() {
    try {
      var v = localStorage.getItem(STORAGE_KEY);
      return v === 'granted' || v === 'denied' ? v : null;
    } catch (e) { return null; }
  }
  function storeChoice(v) {
    try { localStorage.setItem(STORAGE_KEY, v); } catch (e) { /* private mode */ }
  }
  function applyChoice(v) {
    var personal = v === 'granted' && !gpc ? 'granted' : 'denied';
    window.gtag('consent', 'update', {
      analytics_storage: v, ad_storage: v, ad_user_data: personal, ad_personalization: personal
    });
  }

  var stored = readChoice();
  if (stored) applyChoice(stored);

  // ---- loaders ----
  function loadScript(src, attrs) {
    var s = document.createElement('script');
    s.async = true;
    s.src = src;
    if (attrs) Object.keys(attrs).forEach(function (k) { s.setAttribute(k, attrs[k]); });
    document.head.appendChild(s);
  }

  var gtmId = String(analyticsCfg.gtmId || '');
  var gaId = String(analyticsCfg.ga4Id || '');
  var useGtm = GTM_RE.test(gtmId);
  var useGa = !useGtm && GA_RE.test(gaId);
  var analyticsOn = useGtm || useGa;
  if (useGtm) {
    window.dataLayer.push({ 'gtm.start': new Date().getTime(), event: 'gtm.js' });
    loadScript('https://www.googletagmanager.com/gtm.js?id=' + encodeURIComponent(gtmId));
  } else if (useGa) {
    loadScript('https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(gaId));
    window.gtag('js', new Date());
    window.gtag('config', gaId);
  }

  var adClient = String(adsCfg.client || '');
  var adsOn = adsCfg.enabled !== false && PUB_RE.test(adClient);
  if (adsOn) {
    loadScript('https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' +
      encodeURIComponent(adClient), { crossorigin: 'anonymous' });
  }

  // ---- ad slots (lazy, no layout shift: reserve min-height in CSS) ----
  var io = 'IntersectionObserver' in window ? new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (!e.isIntersecting) return;
      io.unobserve(e.target);
      fillSlot(e.target);
    });
  }, { rootMargin: '400px 0px' }) : null;

  function fillSlot(el) {
    var slot = (adsCfg.slots || {})[el.getAttribute('data-ad')];
    var ins = document.createElement('ins');
    ins.className = 'adsbygoogle';
    ins.style.display = 'block';
    ins.setAttribute('data-ad-client', adClient);
    ins.setAttribute('data-ad-slot', slot);
    ins.setAttribute('data-ad-format', el.getAttribute('data-ad-format') || 'auto');
    ins.setAttribute('data-full-width-responsive', 'true');
    el.appendChild(ins);
    try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch (e) { /* blocked */ }
  }

  function renderAds(root) {
    var els = (root || document).querySelectorAll('.ad-slot[data-ad]:not([data-ad-state])');
    Array.prototype.forEach.call(els, function (el) {
      var key = el.getAttribute('data-ad');
      var slot = (adsCfg.slots || {})[key];
      if (adsOn && SLOT_RE.test(String(slot || ''))) {
        el.setAttribute('data-ad-state', 'pending');
        if (io) io.observe(el); else fillSlot(el);
      } else if (debugAds) {
        el.setAttribute('data-ad-state', 'debug');
        el.textContent = 'Ad slot: ' + key;
      } else {
        el.setAttribute('data-ad-state', 'off');
        el.hidden = true;
        var host = el.closest('[data-ad-host]');
        if (host) host.hidden = true;
      }
    });
  }

  // ---- built-in consent banner ----
  function inEuropeGuess() {
    try { return /^Europe\//.test(Intl.DateTimeFormat().resolvedOptions().timeZone || ''); }
    catch (e) { return true; }
  }

  // Optional translations: translated pages inline {"rt.consent.text": "...", ...} as <script type="application/json" id="i18n">.
  var I18N = null;
  function tr(key, fallback) {
    if (I18N === null) {
      I18N = {};
      try { var node = document.getElementById('i18n'); if (node) I18N = JSON.parse(node.textContent) || {}; } catch (e) { I18N = {}; }
    }
    return typeof I18N[key] === 'string' ? I18N[key] : fallback;
  }

  var banner = null;
  function showBanner() {
    if (banner) { banner.hidden = false; return; }
    banner = document.createElement('div');
    banner.className = 'consent-banner';
    banner.setAttribute('role', 'dialog');
    banner.setAttribute('aria-live', 'polite');
    banner.setAttribute('aria-label', tr('rt.consent.label', 'Cookie consent'));

    var p = document.createElement('p');
    p.textContent = tr('rt.consent.text', 'We use cookies for anonymous analytics and to show ads that keep this site free.') + ' ';
    var a = document.createElement('a');
    a.href = new URL('privacy.html', ROOT).href;
    a.textContent = tr('rt.consent.privacy', 'Privacy policy');
    p.appendChild(a);

    var actions = document.createElement('div');
    actions.className = 'consent-actions';
    [[tr('rt.consent.reject', 'Reject non-essential'), 'denied', 'btn btn-ghost'], [tr('rt.consent.accept', 'Accept'), 'granted', 'btn btn-primary']]
      .forEach(function (b) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = b[2];
        btn.textContent = b[0];
        btn.addEventListener('click', function () {
          storeChoice(b[1]);
          applyChoice(b[1]);
          banner.hidden = true;
          track('consent_choice', { choice: b[1] });
        });
        actions.appendChild(btn);
      });

    banner.appendChild(p);
    banner.appendChild(actions);
    document.body.appendChild(banner);
  }

  function openConsent() {
    if (consentCfg.mode === 'google-cmp') {
      window.googlefc = window.googlefc || {};
      window.googlefc.callbackQueue = window.googlefc.callbackQueue || [];
      window.googlefc.callbackQueue.push(function () {
        if (typeof window.googlefc.showRevocationMessage === 'function') window.googlefc.showRevocationMessage();
      });
      return;
    }
    showBanner();
  }

  // ---- analytics ----
  function track(name, params) {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(name)) return;
    if (debugAds && window.console) console.debug('[track]', name, params || {});
    if (useGa) { window.gtag('event', name, params || {}); return; }
    if (useGtm) {
      // Flat keys so a GA4 Event tag can map them with Data Layer Variables; reserved gtm.* keys are dropped.
      var msg = { event: name };
      Object.keys(params || {}).forEach(function (k) { if (/^[a-z][a-z0-9_]{0,39}$/.test(k)) msg[k] = params[k]; });
      window.dataLayer.push(msg);
    }
  }

  function init() {
    renderAds(document);
    var mode = consentCfg.mode || 'builtin';
    if (mode === 'builtin' && !stored && (consentCfg.bannerEverywhere || inEuropeGuess())) showBanner();
    document.addEventListener('click', function (e) {
      var t = e.target.closest && e.target.closest('[data-consent-open]');
      if (t) { e.preventDefault(); openConsent(); }
    });
    if (mode === 'none') {
      Array.prototype.forEach.call(document.querySelectorAll('[data-consent-open]'), function (el) { el.hidden = true; });
    }
  }

  window.Site = { track: track, renderAds: renderAds, openConsent: openConsent, adsEnabled: adsOn, analyticsEnabled: analyticsOn };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
