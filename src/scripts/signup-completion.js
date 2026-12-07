(() => {
  const MEASUREMENT_ID = 'G-3NXS6QFKHZ';
  const CONTEXT_KEY = 'donde:public-analytics-context';
  const REDEMPTION_PATH = '/api/registro/verificado/';
  const TAG_TIMEOUT_MS = 2500;
  const PRODUCTION_HOST = 'dondeaprendoaws.com';
  const COMPLETION_PATH = '/registro/verificado/';
  let redemptionStarted = false;
  let settled = false;
  let sent = false;

  function contentLanguage() {
    const value = document.documentElement?.lang;
    return typeof value === 'string' && /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u.test(value)
      ? value : undefined;
  }

  function readContext() {
    let context;
    try {
      const stored = window.sessionStorage?.getItem(CONTEXT_KEY);
      context = stored ? JSON.parse(stored) : undefined;
    } catch {
      context = undefined;
    }
    if (!context || typeof context.clientId !== 'string' || !context.clientId
      || typeof context.sessionId !== 'string' || !context.sessionId) return undefined;
    const expiresAt = context.expiresAt;
    if (!Number.isFinite(expiresAt) || Date.now() >= expiresAt) return undefined;
    const language = contentLanguage();
    return language ? { ...context, language } : undefined;
  }

  function isProductionCompletion() {
    try {
      const page = new URL(window.location.href);
      return page.protocol === 'https:'
        && page.hostname === PRODUCTION_HOST
        && page.pathname === COMPLETION_PATH;
    } catch {
      return false;
    }
  }

  function stopWithoutEvent() {
    if (!settled) settled = true;
  }

  function sendSignup(context) {
    if (settled || sent) return;
    sent = true;
    window.gtag('event', 'sign_up', {
      method: 'Cognito',
      content_language: context.language,
    });
    settled = true;
  }

  function redeem(context) {
    if (redemptionStarted || settled) return;
    redemptionStarted = true;
    fetch(REDEMPTION_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    }).then((response) => response.ok ? response.json() : { eligible: false })
      .then((result) => {
        if (result?.eligible === true) sendSignup(context);
        else stopWithoutEvent();
      })
      .catch(stopWithoutEvent);
  }

  function waitForTag(context) {
    if (typeof window.gtag !== 'function') {
      window.dataLayer = window.dataLayer || [];
      window.gtag = function gtag() { window.dataLayer.push(arguments); };
      window.gtag('js', new Date());
      window.gtag('config', MEASUREMENT_ID, {
        send_page_view: false,
        page_location: `${window.location.origin}/registro/verificado/`,
        page_referrer: '',
      });

      const tag = document.createElement('script');
      tag.async = true;
      tag.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`;
      document.head.appendChild(tag);
    }

    let finished = false;
    let currentClientId;
    let currentSessionId;
    const acceptIdentity = (kind, value) => {
      if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
      if (typeof value !== 'string' || !value || value.length > 256 || /[\u0000-\u001f\u007f]/u.test(value)) {
        finished = true;
        stopWithoutEvent();
        return;
      }
      if (kind === 'client_id') currentClientId = value;
      else currentSessionId = value;
      if (currentClientId === undefined || currentSessionId === undefined) return;
      if (currentClientId !== context.clientId || currentSessionId !== String(context.sessionId)) {
        finished = true;
        stopWithoutEvent();
        return;
      }
      complete();
    };
    const complete = () => {
      if (finished) return;
      finished = true;
      window.clearTimeout?.(timeout);
      redeem(context);
    };
    const timeout = window.setTimeout(() => {
      finished = true;
      stopWithoutEvent();
    }, TAG_TIMEOUT_MS);
    try {
      window.gtag('get', MEASUREMENT_ID, 'client_id', (value) => {
        acceptIdentity('client_id', value);
      });
      window.gtag('get', MEASUREMENT_ID, 'session_id', (value) => {
        acceptIdentity('session_id', value);
      });
    } catch {
      window.clearTimeout?.(timeout);
      stopWithoutEvent();
    }
  }

  if (!isProductionCompletion()) stopWithoutEvent();
  else {
    const context = readContext();
    if (context) waitForTag(context);
    else stopWithoutEvent();
  }
})();
