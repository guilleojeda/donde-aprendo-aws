import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const script = readFileSync('src/scripts/signup-completion.js', 'utf8');
const publicAnalytics = readFileSync('public/assets/analytics.js', 'utf8');

function createHarness({ context, redemption = { eligible: true }, tagIdentity = context,
  href = 'https://dondeaprendoaws.com/registro/verificado/' } = {}) {
  const calls = [];
  const fetchCalls = [];
  const sessionValues = new Map();
  if (context) sessionValues.set('donde:public-analytics-context', JSON.stringify(context));
  const window = {
    location: new URL(href),
    sessionStorage: {
      getItem: (key) => sessionValues.get(key) ?? null,
      setItem: (key, value) => sessionValues.set(key, String(value)),
    },
    setTimeout() { return 1; },
    clearTimeout() {},
    gtag(...args) {
      calls.push(args);
      if (args[0] === 'get') args[3]?.(args[2] === 'client_id' ? tagIdentity?.clientId : tagIdentity?.sessionId);
    },
  };
  const document = {
    documentElement: { lang: 'es-AR' },
    createElement: () => ({}),
    head: { appendChild() {} },
  };
  const fetch = async (...args) => {
    fetchCalls.push(args);
    return new Response(JSON.stringify(redemption), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const contextObject = { window, document, fetch, Response, URL, setTimeout() {} };
  return {
    calls,
    fetchCalls,
    sessionValues,
    run() { runInNewContext(script, contextObject); },
  };
}

test('completion does not redeem or emit when the prior public tag context is absent or blocked', async () => {
  const absent = createHarness();
  absent.run();
  await Promise.resolve();
  assert.equal(absent.fetchCalls.length, 0);
  assert.equal(absent.calls.length, 0);

  const blocked = createHarness({ context: { state: 'blocked', priorPublicSession: false } });
  blocked.run();
  await Promise.resolve();
  assert.equal(blocked.fetchCalls.length, 0);
  assert.equal(blocked.calls.length, 0);

  const expired = createHarness({
    context: { state: 'ready', priorPublicSession: true, expiresAt: Date.now() - 1, language: 'es' },
  });
  expired.run();
  await Promise.resolve();
  assert.equal(expired.fetchCalls.length, 0);
  assert.equal(expired.calls.length, 0);

  const mismatch = createHarness({
    context: {
      state: 'ready', priorPublicSession: true, expiresAt: Date.now() + 60_000,
      clientId: 'client', sessionId: 'session', language: 'es',
    },
    tagIdentity: { clientId: 'new-client', sessionId: 'new-session' },
  });
  mismatch.run();
  await Promise.resolve();
  assert.equal(mismatch.fetchCalls.length, 0);
  assert.equal(mismatch.calls.filter(([name]) => name === 'event').length, 0);

  for (const href of [
    'https://preview.dondeaprendoaws.com/registro/verificado/',
    'http://dondeaprendoaws.com/registro/verificado/',
    'https://dondeaprendoaws.com/otra/',
  ]) {
    const guarded = createHarness({
      href,
      context: {
        state: 'ready', priorPublicSession: true, expiresAt: Date.now() + 60_000,
        clientId: 'client', sessionId: 'session', language: 'es',
      },
    });
    guarded.run();
    await Promise.resolve();
    assert.equal(guarded.fetchCalls.length, 0, href);
    assert.equal(guarded.calls.length, 0, href);
  }
});

test('completion redeems only after a usable prior public tag context and emits sign_up once', async () => {
  const harness = createHarness({
    context: {
      state: 'ready', priorPublicSession: true, expiresAt: Date.now() + 60_000,
      clientId: 'client', sessionId: 'session', language: 'es-AR',
    },
  });
  harness.run();
  await Promise.resolve();
  assert.equal(harness.fetchCalls.length, 1);
  assert.equal(harness.fetchCalls[0][0], '/api/registro/verificado/');
  assert.equal(harness.fetchCalls[0][1].method, 'POST');
  await new Promise((resolve) => setImmediate(resolve));
  const events = harness.calls.filter(([name]) => name === 'event');
  assert.equal(events.length, 1);
  assert.equal(events[0][1], 'sign_up');
  assert.deepEqual(JSON.parse(JSON.stringify(events[0][2])), {
    method: 'Cognito', content_language: 'es-AR',
  });
});

test('reloading completion can retry the fixed redemption without emitting a duplicate event', async () => {
  const harness = createHarness({
    context: {
      state: 'ready', priorPublicSession: true, expiresAt: Date.now() + 60_000,
      clientId: 'client', sessionId: 'session', language: 'es',
    },
    redemption: { eligible: false },
  });
  harness.run();
  harness.run();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.fetchCalls.length, 2);
  assert.equal(harness.calls.filter(([name]) => name === 'event').length, 0);
});

test('a fresh completion document uses only the stored prior public context and sends no page_view or attribution', async () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  };
  class TestCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  const publicPage = new URL('https://dondeaprendoaws.com/aprender/?utm_source=newsletter&utm_campaign=curso');
  const publicWindow = {
    location: publicPage,
    navigator: { language: 'en-US' },
    CustomEvent: TestCustomEvent,
    sessionStorage: storage,
    dispatchEvent() {},
    gtag(...args) {
      if (args[0] === 'get') args[3]?.('fixture-client-id');
    },
  };
  const publicDocument = {
    referrer: '',
    documentElement: { lang: 'es-AR' },
    querySelector: () => null,
    createElement: () => ({}),
    head: { appendChild() {} },
    addEventListener() {},
  };
  runInNewContext(publicAnalytics, {
    window: publicWindow,
    document: publicDocument,
    Date,
    URL,
    URLSearchParams,
    CustomEvent: TestCustomEvent,
  });
  assert.ok(values.has('donde:public-analytics-context'));

  const completionPage = new URL('https://dondeaprendoaws.com/registro/verificado/');
  let tagAppended = false;
  const completionWindow = {
    location: completionPage,
    sessionStorage: storage,
    dataLayer: [],
    setTimeout: () => 1,
    clearTimeout() {},
  };
  const completionDocument = {
    documentElement: { lang: 'es' },
    createElement: () => ({}),
    head: {
      appendChild() {
        tagAppended = true;
      },
    },
  };
  const fetch = async () => new Response(JSON.stringify({ eligible: true }), { status: 200 });
  runInNewContext(script, {
    window: completionWindow,
    document: completionDocument,
    fetch,
    Response,
    Date,
    URL,
  });
  assert.equal(tagAppended, true);
  // The external tag has loaded: process its queued gtag get command without
  // sending a ready event or sharing the previous window.
  for (const entry of completionWindow.dataLayer ?? []) {
    if (entry[0] === 'get') entry[3]?.('fixture-client-id');
  }
  await new Promise((resolve) => setImmediate(resolve));

  const calls = completionWindow.dataLayer;
  const normalizedCalls = calls.map((entry) => Array.from(entry));
  const events = normalizedCalls.filter(([name]) => name === 'event');
  assert.deepEqual(JSON.parse(JSON.stringify(events)), [[
    'event', 'sign_up', { method: 'Cognito', content_language: 'es' },
  ]]);
  assert.equal(normalizedCalls.some(([name]) => name === 'page_view'), false);
  const config = normalizedCalls.find(([name]) => name === 'config');
  assert.equal(config?.[2]?.send_page_view, false);
  assert.equal(config?.[2]?.page_referrer, '');
  assert.doesNotMatch(JSON.stringify(normalizedCalls), /newsletter|curso|cognito|amazon/u);
});
