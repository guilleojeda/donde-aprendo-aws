import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ORIGIN,
  callbackRequest,
  createAccountHarness,
  createAccountStore,
  makeIdentity,
  makeRequest,
  sessionCookieFrom,
  startLogin,
  location,
} from './fixtures/account-auth.mjs';

const START = 1_900_000_000_000;

function addSignupMarkers(store, markerByIdentity = new Map()) {
  const claims = new Set();
  store.signupMarkers = markerByIdentity;
  store.getSignupMarker = async (identity) => markerByIdentity.get(JSON.stringify([identity.issuer, identity.sub])) ?? null;
  store.claimSignupAnalytics = async (identity, details) => {
    const key = JSON.stringify([identity.issuer, identity.sub]);
    const marker = markerByIdentity.get(key);
    if (!marker || marker.verifiedAt !== details.verifiedAt
      || marker.verifiedAt < details.startedAt || marker.verifiedAt > details.endedAt) return false;
    if (claims.has(key)) return false;
    claims.add(key);
    return true;
  };
  return claims;
}

function signupRequest(cookie, options = {}) {
  return makeRequest('/api/registro/verificado/', {
    method: options.method ?? 'POST',
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(options.originHeader === undefined ? { origin: ORIGIN } : { origin: options.originHeader }),
      ...(options.headers ?? {}),
    },
    body: options.body,
  });
}

async function completeSignup({ now = START, marker = { verifiedAt: START + 500 } } = {}) {
  let currentTime = now;
  const store = createAccountStore();
  addSignupMarkers(store, new Map([[JSON.stringify([makeIdentity().issuer, makeIdentity().sub]), marker]]));
  const harness = await createAccountHarness({ store, now: () => currentTime });
  const login = await startLogin(harness, '/cuenta/registro/');
  currentTime = Math.max(currentTime, marker.verifiedAt);
  const callback = await harness.auth.handle(callbackRequest(login));
  const sessionCookie = sessionCookieFrom(callback, currentTime);
  return { harness, store, login, callback, sessionCookie, currentTime };
}

test('a fresh verified signup returns to the public completion page and grants one GA redemption', async () => {
  const { harness, store, callback, sessionCookie, currentTime } = await completeSignup();

  assert.equal(location(callback).pathname, '/registro/verificado/');
  assert.ok(sessionCookie);
  const session = [...store.sessions.values()][0];
  assert.equal(session.signupIntent, 'self-signup');
  assert.equal(session.signupStartedAt, START);
  assert.equal(session.signupEndedAt, currentTime);
  assert.equal(session.signupVerifiedAt, START + 500);
  assert.doesNotMatch(JSON.stringify(session), /G-3NXS6QFKHZ|clientId|sessionId|measurement/iu);

  const first = await harness.auth.handle(signupRequest(sessionCookie));
  assert.deepEqual(await first.json(), { eligible: true });
  const replay = await harness.auth.handle(signupRequest(sessionCookie));
  assert.deepEqual(await replay.json(), { eligible: false });
  assert.match(first.headers.get('cache-control') ?? '', /private/i);
  assert.match(first.headers.get('cache-control') ?? '', /no-store/i);
});

test('a marker outside the signup attempt window cannot be redeemed', async () => {
  const { harness, callback, sessionCookie } = await completeSignup({ marker: { verifiedAt: START - 1 } });
  assert.equal(location(callback).pathname, '/cuenta/');
  assert.ok(sessionCookie);
  const response = await harness.auth.handle(signupRequest(sessionCookie));
  assert.deepEqual(await response.json(), { eligible: false });
});

test('a marker carrying a different subject cannot become the signup receipt', async () => {
  const { harness, callback, sessionCookie } = await completeSignup({
    marker: { verifiedAt: START, identity: makeIdentity({ sub: 'another-subject' }) },
  });
  assert.equal(location(callback).pathname, '/cuenta/');
  assert.ok(sessionCookie);
  assert.deepEqual(await (await harness.auth.handle(signupRequest(sessionCookie))).json(), { eligible: false });
});

test('ordinary login and callback replay do not acquire signup permission', async () => {
  const store = createAccountStore();
  addSignupMarkers(store, new Map([[JSON.stringify([makeIdentity().issuer, makeIdentity().sub]), { verifiedAt: START + 500 }]]));
  const harness = await createAccountHarness({ store, now: () => START });
  const login = await startLogin(harness, '/cuenta/ingresar/');
  const callback = await harness.auth.handle(callbackRequest(login));
  const sessionCookie = sessionCookieFrom(callback, START);
  assert.equal(location(callback).pathname, '/cuenta/');
  assert.ok(sessionCookie);
  assert.deepEqual(await (await harness.auth.handle(signupRequest(sessionCookie))).json(), { eligible: false });

  const replay = await harness.auth.handle(callbackRequest(login));
  assert.equal(location(replay).searchParams.get('estado'), 'acceso-invalido');
});

test('a signup without a durable marker remains a normal account return', async () => {
  const store = createAccountStore();
  addSignupMarkers(store, new Map());
  const harness = await createAccountHarness({ store, now: () => START });
  const login = await startLogin(harness, '/cuenta/registro/');
  const callback = await harness.auth.handle(callbackRequest(login));
  const sessionCookie = sessionCookieFrom(callback, START);
  assert.equal(location(callback).pathname, '/cuenta/');
  assert.ok(sessionCookie);
  assert.equal(Object.hasOwn([...store.sessions.values()][0], 'signupIntent'), false);
  assert.deepEqual(await (await harness.auth.handle(signupRequest(sessionCookie))).json(), { eligible: false });
});

test('concurrent redemption claims only one permission', async () => {
  const { harness, sessionCookie } = await completeSignup();
  const responses = await Promise.all([
    harness.auth.handle(signupRequest(sessionCookie)),
    harness.auth.handle(signupRequest(sessionCookie)),
  ]);
  const results = await Promise.all(responses.map((response) => response.json()));
  assert.deepEqual(results.sort((left, right) => Number(right.eligible) - Number(left.eligible)), [
    { eligible: true },
    { eligible: false },
  ]);
});

test('redemption is strict same-origin POST with a fixed no-store result', async () => {
  const { harness, sessionCookie } = await completeSignup();
  for (const request of [
    signupRequest(sessionCookie, { method: 'GET' }),
    signupRequest(sessionCookie, { originHeader: 'https://attacker.invalid' }),
    signupRequest(undefined),
  ]) {
    const response = await harness.auth.handle(request);
    assert.ok([403, 405, 200].includes(response.status));
    assert.match(response.headers.get('cache-control') ?? '', /private/i);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/i);
  }
});

test('a deleted account cannot redeem a previously eligible session', async () => {
  const { harness, store, sessionCookie } = await completeSignup();
  store.accounts.clear();
  const response = await harness.auth.handle(signupRequest(sessionCookie));
  assert.deepEqual(await response.json(), { eligible: false });
});

test('a receipt outside the short post-callback window cannot redeem', async () => {
  const { harness, store, sessionCookie } = await completeSignup();
  const session = [...store.sessions.values()][0];
  session.signupEndedAt -= 10 * 60 * 1000 + 1;
  const response = await harness.auth.handle(signupRequest(sessionCookie));
  assert.deepEqual(await response.json(), { eligible: false });
});
