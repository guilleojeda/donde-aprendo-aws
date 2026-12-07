(() => {
  const MEASUREMENT_ID = 'G-3NXS6QFKHZ';
  const PRODUCTION_HOST = 'dondeaprendoaws.com';
  const PRIVATE_PATHS = ['/api/admin', '/api/creador', '/cuenta', '/registro/verificado'];
  const CONTEXT_KEY = 'donde:public-analytics-context';
  const CONTEXT_TTL_MS = 10 * 60 * 1000;
  const FALLBACK_PAGE_TITLE = '¿Dónde Aprendo AWS?';
  const CREATOR_PAGE_TITLE = 'Creadores AWS | ¿Dónde Aprendo AWS?';
  const CAMPAIGN_FIELDS = {
    utm_id: 'campaign_id',
    utm_source: 'campaign_source',
    utm_medium: 'campaign_medium',
    utm_campaign: 'campaign_name',
    utm_term: 'campaign_term',
    utm_content: 'campaign_content',
  };
  const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;
  const SAFE_CAMPAIGN_VALUE = /^[\p{L}\p{N}][\p{L}\p{N}._~-]{0,99}$/u;
  const TOKEN_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u;
  const SENSITIVE_CAMPAIGN_VALUE = /(?:^|[-_.])(bearer|basic|token|secret|password|passwd|authorization|nonce|state|code|pkce)(?:$|[-_.])/iu;
  const SENSITIVE_TITLE = /(?:[^\s@]+@[^\s@]+\.[^\s@]+|https?:\/\/|\be-?mail\b|\btoken\b|(?:^|[?&])(email|token|code|state|nonce|pkce|password)=)/iu;

  function isPrivatePath(pathname) {
    return PRIVATE_PATHS.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  }

  function isAlternateOwnedHost(hostname) {
    const host = hostname.toLowerCase();
    return host !== PRODUCTION_HOST
      && (host === `www.${PRODUCTION_HOST}`
        || host.endsWith(`.${PRODUCTION_HOST}`)
        || host.endsWith('.amplifyapp.com'));
  }

  function isCognitoHost(hostname) {
    const host = hostname.toLowerCase();
    return host === 'amazoncognito.com'
      || host.endsWith('.amazoncognito.com')
      || host.startsWith('cognito-idp.')
      || host.includes('.cognito-idp.');
  }

  function parseUrl(value, base) {
    try {
      return new URL(value, base);
    } catch {
      return undefined;
    }
  }

  function safeCampaignValue(value, fieldName) {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    const isEmailMedium = fieldName === 'campaign_medium' && trimmed.toLowerCase() === 'email';
    if (!trimmed || trimmed.length > 100 || CONTROL_CHARACTERS.test(trimmed)
      || !SAFE_CAMPAIGN_VALUE.test(trimmed) || TOKEN_SHAPE.test(trimmed)
      || (!isEmailMedium && SENSITIVE_CAMPAIGN_VALUE.test(trimmed))) return undefined;
    return trimmed;
  }

  function campaignFields(url) {
    const fields = {};
    for (const [queryName, fieldName] of Object.entries(CAMPAIGN_FIELDS)) {
      const values = url.searchParams.getAll(queryName);
      if (values.length !== 1) continue;
      const value = safeCampaignValue(values[0], fieldName);
      if (value !== undefined) fields[fieldName] = value;
    }
    return fields;
  }

  function sanitizeUrl(value, base, { requireAbsolute = false } = {}) {
    if (typeof value !== 'string' || CONTROL_CHARACTERS.test(value)) return undefined;
    if (requireAbsolute && !/^https?:\/\//iu.test(value)) return undefined;
    const url = parseUrl(value, base);
    if (!url || !['http:', 'https:'].includes(url.protocol) || !url.hostname
      || url.username || url.password || isCognitoHost(url.hostname)
      || isAlternateOwnedHost(url.hostname)
      || (url.hostname === PRODUCTION_HOST && isPrivatePath(url.pathname))) return undefined;
    url.search = '';
    url.hash = '';
    return url;
  }

  function originUrl(url) {
    return new URL(`${url.origin}/`);
  }

  function currentHref() {
    if (typeof window.location?.href === 'string') return window.location.href;
    const location = window.location || {};
    return `${location.protocol || 'https:'}//${location.host || location.hostname}${location.pathname || '/'}${location.search || ''}${location.hash || ''}`;
  }

  function contentLanguage() {
    const value = document.documentElement?.lang;
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u.test(trimmed) ? trimmed : undefined;
  }

  function canonicalPageLocation(page) {
    const canonicalElement = document.querySelector?.('link[rel="canonical"]');
    const canonicalValue = canonicalElement?.getAttribute?.('href');
    const canonical = typeof canonicalValue === 'string'
      ? sanitizeUrl(canonicalValue, page.href, { requireAbsolute: true })
      : undefined;
    if (canonical?.protocol === 'https:' && canonical.hostname === PRODUCTION_HOST) {
      return { url: canonical, canonical: true };
    }
    return { url: originUrl(page), canonical: false };
  }

  function safePageTitle({ page, location }) {
    if (page.pathname.startsWith('/c/')) return CREATOR_PAGE_TITLE;
    if (!location.canonical) return FALLBACK_PAGE_TITLE;
    const title = typeof document.title === 'string' ? document.title.trim() : '';
    if (!title || title.length > 160 || CONTROL_CHARACTERS.test(title) || SENSITIVE_TITLE.test(title)) {
      return FALLBACK_PAGE_TITLE;
    }
    return title;
  }

  function pageContext() {
    const page = parseUrl(currentHref());
    if (!page || page.protocol !== 'https:' || page.hostname !== PRODUCTION_HOST || isPrivatePath(page.pathname)) {
      return undefined;
    }
    const location = canonicalPageLocation(page);

    const referrerValue = document.referrer;
    const referrerUrl = typeof referrerValue === 'string'
      ? sanitizeUrl(referrerValue, undefined, { requireAbsolute: true })
      : undefined;
    const referrer = referrerUrl && !(referrerUrl.hostname === PRODUCTION_HOST && isPrivatePath(referrerUrl.pathname))
      ? originUrl(referrerUrl)
      : undefined;
    return {
      campaign: campaignFields(page),
      language: contentLanguage(),
      location: location.url,
      title: safePageTitle({ page, location }),
      referrer,
    };
  }

  function publishContext(clientId, sessionId) {
    const context = {
      expiresAt: Date.now() + CONTEXT_TTL_MS,
      clientId,
      sessionId,
    };
    try {
      window.sessionStorage?.setItem(CONTEXT_KEY, JSON.stringify(context));
    } catch {
      // A blocked session store must not stop public measurement.
    }
  }

  function start() {
    if (window.__dondeAnalyticsStarted || typeof document?.createElement !== 'function') return;
    const context = pageContext();
    if (!context) return;

    window.__dondeAnalyticsStarted = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };
    window.gtag('js', new Date());

    const pageLocation = context.location.href;
    const pageReferrer = context.referrer?.href || '';
    const pageTitle = context.title;
    const config = {
      send_page_view: false,
      page_location: pageLocation,
      page_referrer: pageReferrer,
      page_title: pageTitle,
      ...(context.language ? { content_language: context.language } : {}),
      ...context.campaign,
    };
    window.gtag('config', MEASUREMENT_ID, config);
    window.gtag('event', 'page_view', {
      page_location: pageLocation,
      page_referrer: pageReferrer,
      page_title: pageTitle,
      ...(context.language ? { content_language: context.language } : {}),
    });

    let clientId;
    let sessionId;
    let published = false;
    function publishIfReady() {
      if (published || clientId === undefined || sessionId === undefined) return;
      published = true;
      publishContext(clientId, sessionId);
    }
    function acceptIdentity(kind, value) {
      if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
      if (typeof value !== 'string' || !value || value.length > 256 || CONTROL_CHARACTERS.test(value)) return;
      if (kind === 'client_id') clientId = value;
      else sessionId = value;
      publishIfReady();
    }
    window.gtag('get', MEASUREMENT_ID, 'client_id', (value) => acceptIdentity('client_id', value));
    window.gtag('get', MEASUREMENT_ID, 'session_id', (value) => acceptIdentity('session_id', value));

    if (typeof document.addEventListener === 'function') {
      document.addEventListener('click', (event) => {
        try {
          const link = event?.target?.closest?.('a[href]');
          if (!link) return;
          const rawHref = typeof link.href === 'string' ? link.href : link.getAttribute?.('href');
          const destination = sanitizeUrl(rawHref, pageLocation);
          if (!destination || destination.origin === context.location.origin) return;
          window.gtag('event', 'click', {
            link_domain: destination.hostname,
            link_url: originUrl(destination).href,
            outbound: true,
            ...(context.language ? { content_language: context.language } : {}),
          });
        } catch {
          // Analytics is optional and must never affect navigation or rendering.
        }
      }, true);
    }

    const tag = document.createElement('script');
    tag.async = true;
    tag.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`;
    document.head.appendChild(tag);
  }

  start();
})();
