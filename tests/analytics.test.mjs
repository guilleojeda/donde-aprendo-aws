import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync('public/assets/analytics.js', 'utf8');

function createHarness({
  href = 'https://dondeaprendoaws.com/',
  referrer = '',
  language = 'es',
  browserLanguage = 'en-US',
  canonical,
  tagValues,
  title = 'Aprende AWS en español | ¿Dónde Aprendo AWS?',
} = {}) {
  const page = new URL(href);
  const appended = [];
  const listeners = new Map();
  const dispatched = [];
  const sessionValues = new Map();
  class TestCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }
  const window = {
    location: page,
    navigator: { language: browserLanguage },
    gtag: (...args) => {
      window.dataLayer = window.dataLayer || [];
      window.dataLayer.push(args);
      if (args[0] === 'get' && tagValues && typeof args[3] === 'function') {
        args[3](tagValues[args[2]]);
      }
    },
    CustomEvent: TestCustomEvent,
    dispatchEvent: (event) => dispatched.push(event),
    sessionStorage: {
      getItem: (key) => sessionValues.get(key) ?? null,
      setItem: (key, value) => sessionValues.set(key, String(value)),
    },
  };
  const document = {
    location: page,
    referrer,
    title,
    documentElement: { lang: language },
    head: { appendChild: (tag) => appended.push(tag) },
    createElement: () => ({}),
    querySelector: (selector) => selector === 'link[rel="canonical"]' && canonical
      ? { getAttribute: (name) => name === 'href' ? canonical : null }
      : null,
    addEventListener: (type, listener) => listeners.set(type, listener),
  };
  const context = { window, document, Date, URL, URLSearchParams, CustomEvent: TestCustomEvent };

  function run() {
    runInNewContext(script, context);
  }

  function click(hrefToClick) {
    const destination = new URL(hrefToClick, page.href);
    const link = {
      href: destination.href,
      getAttribute: (name) => name === 'href' ? hrefToClick : null,
    };
    const target = { closest: (selector) => selector === 'a[href]' ? link : null };
    listeners.get('click')?.({ target });
  }

  function calls(command) {
    return (window.dataLayer ?? [])
      .map((entry) => JSON.parse(JSON.stringify(Array.from(entry))))
      .filter(([name]) => name === command);
  }

  return { appended, calls, click, dispatched, run, sessionValues, window, document };
}

test('preview, private, completion, and alternate hosts do not initialize or load Google Analytics', () => {
  for (const href of [
    'https://main.d33kh9d3cyassq.amplifyapp.com/',
    'https://www.dondeaprendoaws.com/',
    'https://guilleojeda.com/',
    'https://dondeaprendoaws.com/cuenta/?email=private@example.com',
    'https://dondeaprendoaws.com/registro/verificado/?code=private',
  ]) {
    const harness = createHarness({ href });
    harness.run();
    assert.equal(harness.window.dataLayer, undefined, href);
    assert.deepEqual(harness.appended, [], href);
  }
});

test('public production loader sends one sanitized page_view with HTML language and safe campaign fields', () => {
  const harness = createHarness({
    href: 'https://dondeaprendoaws.com/aprender/?utm_source=newsletter&utm_medium=email&utm_campaign=curso-aws&utm_term=serverless&utm_content=hero&utm_id=campaign-42&query=typed&email=person@example.com#private-fragment',
    referrer: 'https://guilleojeda.com/home?utm_source=profile&email=person@example.com&code=secret',
    language: 'es-AR',
    browserLanguage: 'en-US',
    canonical: 'https://dondeaprendoaws.com/aprender/',
    tagValues: { client_id: 'client-123.456', session_id: 'session-987' },
  });

  harness.run();
  harness.run();

  const config = harness.calls('config');
  const pageViews = harness.calls('event').filter(([, name]) => name === 'page_view');
  const identityReads = JSON.parse(JSON.stringify(harness.calls('get').map(([command, id, field]) => [command, id, field])));
  assert.equal(config.length, 1);
  assert.equal(pageViews.length, 1, 'the loader emits one explicit page_view');
  assert.deepEqual(identityReads, [
    ['get', 'G-3NXS6QFKHZ', 'client_id'],
    ['get', 'G-3NXS6QFKHZ', 'session_id'],
  ]);
  assert.equal(config[0][1], 'G-3NXS6QFKHZ');
  assert.equal(harness.appended.length, 1);
  assert.equal(harness.appended[0].src, 'https://www.googletagmanager.com/gtag/js?id=G-3NXS6QFKHZ');
  assert.equal(harness.appended[0].async, true);
  assert.deepEqual(config[0][2], {
    send_page_view: false,
    page_location: 'https://dondeaprendoaws.com/aprender/',
    page_referrer: 'https://guilleojeda.com/',
    page_title: 'Aprende AWS en español | ¿Dónde Aprendo AWS?',
    content_language: 'es-AR',
    campaign_id: 'campaign-42',
    campaign_source: 'newsletter',
    campaign_medium: 'email',
    campaign_name: 'curso-aws',
    campaign_term: 'serverless',
    campaign_content: 'hero',
  });
  assert.deepEqual(pageViews[0][2], {
    page_location: 'https://dondeaprendoaws.com/aprender/',
    page_referrer: 'https://guilleojeda.com/',
    page_title: 'Aprende AWS en español | ¿Dónde Aprendo AWS?',
    content_language: 'es-AR',
  });
  assert.equal(harness.window.__dondeAnalyticsContext, undefined);
  assert.equal(harness.dispatched.length, 0);
  const storedContext = JSON.parse(harness.sessionValues.get('donde:public-analytics-context'));
  assert.deepEqual(Object.keys(storedContext).sort(), ['clientId', 'expiresAt', 'sessionId']);
  assert.equal(storedContext.clientId, 'client-123.456');
  assert.equal(storedContext.sessionId, 'session-987');
  assert.ok(storedContext.expiresAt > Date.now());
  assert.doesNotMatch(JSON.stringify(harness.window.dataLayer), /en-US|person@example\.com|typed|private-fragment|secret/u);
});

test('creator and unsafe noncanonical titles use fixed public page categories', () => {
  const creator = createHarness({
    href: 'https://dondeaprendoaws.com/c/ana/series/secret/',
    canonical: 'https://dondeaprendoaws.com/c/ana/series/secret/',
    title: 'person@example.com token-abc | Serie privada',
    tagValues: { client_id: 'client-1', session_id: 'session-1' },
  });
  creator.run();
  assert.equal(creator.calls('config')[0][2].page_title, 'Creadores AWS | ¿Dónde Aprendo AWS?');
  assert.equal(creator.calls('event').find(([, name]) => name === 'page_view')[2].page_title, 'Creadores AWS | ¿Dónde Aprendo AWS?');

  const noncanonical = createHarness({
    href: 'https://dondeaprendoaws.com/no-encontrado/person@example.com?token=secret',
    title: 'E-mail token secreto',
  });
  noncanonical.run();
  assert.equal(noncanonical.calls('config')[0][2].page_title, '¿Dónde Aprendo AWS?');
  assert.equal(noncanonical.calls('event').find(([, name]) => name === 'page_view')[2].page_title, '¿Dónde Aprendo AWS?');
  assert.doesNotMatch(JSON.stringify(noncanonical.window.dataLayer), /person@example\.com|token secreto/u);
});

test('an uncanonical public 404 falls back to the owned origin without leaking its path', () => {
  const harness = createHarness({
    href: 'https://dondeaprendoaws.com/person@example.com/private-token?email=person@example.com',
  });
  harness.run();
  const config = harness.calls('config')[0][2];
  assert.equal(config.page_location, 'https://dondeaprendoaws.com/');
  assert.doesNotMatch(JSON.stringify(harness.window.dataLayer), /person@example\.com|private-token/u);
});

test('a blocked or not-yet-loaded tag never publishes public completion context', () => {
  const harness = createHarness({ canonical: 'https://dondeaprendoaws.com/' });
  harness.run();
  assert.equal(harness.window.__dondeAnalyticsContext, undefined);
  assert.equal(harness.sessionValues.size, 0);
  assert.equal(harness.dispatched.length, 0);
  assert.equal(harness.calls('get').length, 2);
});

test('campaign fields keep only bounded public values', () => {
  const harness = createHarness({
    href: 'https://dondeaprendoaws.com/?utm_source=newsletter&utm_medium=email&utm_campaign=curso%40person.example&utm_content=free%20course&utm_term=secret&utm_id=abc.def.ghi',
    canonical: 'https://dondeaprendoaws.com/',
  });
  harness.run();
  assert.deepEqual(harness.calls('config')[0][2], {
    send_page_view: false,
    page_location: 'https://dondeaprendoaws.com/',
    page_referrer: '',
    page_title: 'Aprende AWS en español | ¿Dónde Aprendo AWS?',
    content_language: 'es',
    campaign_source: 'newsletter',
    campaign_medium: 'email',
  });
  assert.doesNotMatch(JSON.stringify(harness.window.dataLayer), /person|Bearer|secret|free course/u);
});

test('Cognito, private, malformed, and unsafe referrers never become page_referrer', () => {
  for (const referrer of [
    'https://donde-aprendo-719535286359.auth.us-east-1.amazoncognito.com/oauth2/callback?code=secret&state=secret',
    'https://dondeaprendoaws.com/cuenta/?code=secret',
    'javascript:alert(1)',
    'not a URL',
  ]) {
    const harness = createHarness({ referrer });
    harness.run();
    const config = harness.calls('config')[0][2];
    const pageView = harness.calls('event').find(([, name]) => name === 'page_view')[2];
    assert.equal(config.page_referrer, '', referrer);
    assert.equal(pageView.page_referrer, '', referrer);
    assert.doesNotMatch(JSON.stringify(harness.window.dataLayer), /cognito|secret|alert/u, referrer);
  }
});

test('outbound measurement records one sanitized public destination and no unsafe or internal destinations', () => {
  const harness = createHarness();
  harness.run();

  harness.click('https://aws.amazon.com/certification/?utm_source=site&email=person@example.com&token=secret#fragment');
  harness.click('https://example.com/accounts/person%40example.com/private-token?email=person@example.com');
  harness.click('https://dondeaprendoaws.com/blog/');
  harness.click('https://www.dondeaprendoaws.com/blog/');
  harness.click('javascript:alert(1)');
  harness.click('https://user:password@example.com/private?code=secret');

  const clicks = harness.calls('event').filter(([, name]) => name === 'click');
  assert.equal(clicks.length, 2, 'one public outbound click is emitted per destination without enhanced-measurement duplication');
  assert.deepEqual(clicks[0][2], {
    link_domain: 'aws.amazon.com',
    link_url: 'https://aws.amazon.com/',
    outbound: true,
    content_language: 'es',
  });
  assert.deepEqual(clicks[1][2], {
    link_domain: 'example.com',
    link_url: 'https://example.com/',
    outbound: true,
    content_language: 'es',
  });
  assert.doesNotMatch(JSON.stringify(clicks), /person@example\.com|secret|password|fragment|utm_source/u);
});

test('outbound links with only sensitive query fields keep the public destination but never the query', () => {
  const harness = createHarness();
  harness.run();
  harness.click('https://example.com/invite?email=person@example.com&auth=secret&state=secret');

  const click = harness.calls('event').find(([, name]) => name === 'click');
  assert.deepEqual(click?.[2], {
    link_domain: 'example.com',
    link_url: 'https://example.com/',
    outbound: true,
    content_language: 'es',
  });
  assert.doesNotMatch(JSON.stringify(harness.window.dataLayer), /person@example\.com|secret/u);
});
