import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import {
  createSignupHistoryStore,
  signupDayKey,
  signupMarkerKey,
} from '../src/lib/signup-history.mjs';
import { createPasswordResetHandler } from '../src/api/password-reset.mjs';

const TABLE = 'signup-history-test';
const IDENTITY = {
  issuer: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_example',
  sub: 'signup-subject',
};
const EVENT = {
  triggerSource: 'PostConfirmation_ConfirmSignUp',
  region: 'us-east-1',
  userPoolId: 'us-east-1_example',
  request: { userAttributes: { sub: IDENTITY.sub, email_verified: 'true', email: 'hidden@example.invalid' } },
};

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function conditionalFailure() {
  const error = new Error('conditional check failed');
  error.name = 'TransactionCanceledException';
  error.CancellationReasons = [{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }];
  return error;
}

class FakeDynamoDocumentClient {
  items = new Map();
  calls = [];
  failure;

  failNext(error) {
    this.failure = error;
  }

  async send(command) {
    const input = clone(command.input);
    this.calls.push({ command, input });
    if (this.failure) {
      const failure = this.failure;
      this.failure = undefined;
      throw failure;
    }

    if (command instanceof GetCommand) {
      assert.equal(input.TableName, TABLE);
      return { Item: clone(this.items.get(input.Key.pk)) };
    }
    assert.ok(command instanceof TransactWriteCommand);
    assert.equal(input.TransactItems.length, 2);
    const [markerAction, dayAction] = input.TransactItems;
    assert.ok(markerAction.Put);
    assert.ok(dayAction.Update);
    const marker = markerAction.Put;
    const day = dayAction.Update;
    assert.equal(marker.TableName, TABLE);
    assert.equal(day.TableName, TABLE);
    assert.equal(marker.ConditionExpression, 'attribute_not_exists(pk)');
    assert.equal(marker.Item.pk.startsWith('SIGNUP#'), true);
    assert.equal(day.Key.pk.startsWith('SIGNUP_DAY#'), true);
    assert.equal(day.UpdateExpression, 'SET #signupCount = if_not_exists(#signupCount, :zero) + :one');
    assert.deepEqual(day.ExpressionAttributeNames, { '#signupCount': 'signupCount' });
    assert.deepEqual(day.ExpressionAttributeValues, { ':zero': 0, ':one': 1 });
    if (this.items.has(marker.Item.pk)) throw conditionalFailure();
    this.items.set(marker.Item.pk, clone(marker.Item));
    const existingDay = this.items.get(day.Key.pk) ?? { pk: day.Key.pk };
    existingDay.signupCount = (existingDay.signupCount ?? 0) + 1;
    this.items.set(day.Key.pk, existingDay);
    return {};
  }
}

function makeStore(client = new FakeDynamoDocumentClient()) {
  return { client, store: createSignupHistoryStore({ tableName: TABLE, region: 'us-east-1', client }) };
}

test('signup identity and day keys are private and use the account identity hash', () => {
  const expectedHash = createHash('sha256')
    .update(JSON.stringify([IDENTITY.issuer, IDENTITY.sub]))
    .digest('base64url');
  assert.equal(signupMarkerKey(IDENTITY), `SIGNUP#${expectedHash}`);
  assert.equal(signupMarkerKey(IDENTITY).includes(IDENTITY.sub), false);
  assert.equal(signupDayKey(Date.parse('2026-12-07T23:59:59.999Z')), 'SIGNUP_DAY#2026-12-07');
  assert.throws(() => signupDayKey(-1), /finite timestamp/);
});

test('recordVerification writes one marker and one UTC day counter atomically', async () => {
  const { client, store } = makeStore();
  const verifiedAt = Date.parse('2026-12-07T23:59:59.999Z');

  assert.equal(await store.recordVerification(IDENTITY, verifiedAt), true);
  assert.deepEqual(client.items.get(signupMarkerKey(IDENTITY)), {
    pk: signupMarkerKey(IDENTITY),
    verifiedAt,
  });
  assert.deepEqual(client.items.get(signupDayKey(verifiedAt)), {
    pk: signupDayKey(verifiedAt),
    signupCount: 1,
  });
  const transaction = client.calls[0];
  assert.ok(transaction.command instanceof TransactWriteCommand);
  assert.equal(transaction.input.TransactItems.length, 2);
  assert.equal(JSON.stringify(transaction.input).includes('hidden@example.invalid'), false);
});

test('duplicates, concurrent delivery, and a later-day retry do not increment the counter', async () => {
  const { client, store } = makeStore();
  const first = Date.parse('2026-12-07T12:00:00.000Z');
  const later = Date.parse('2026-12-08T12:00:00.000Z');
  assert.equal(await Promise.all([
    store.recordVerification(IDENTITY, first),
    store.recordVerification(IDENTITY, first),
  ]).then((results) => results.filter(Boolean).length), 1);
  assert.equal(await store.recordVerification(IDENTITY, later), false);
  assert.equal(client.items.get(signupDayKey(first)).signupCount, 1);
  assert.equal(client.items.has(signupDayKey(later)), false);
  assert.equal(client.items.get(signupMarkerKey(IDENTITY)).verifiedAt, first);
});

test('a canceled transaction confirms the marker before treating it as a duplicate', async () => {
  const { client, store } = makeStore();
  const verifiedAt = Date.parse('2026-12-07T12:00:00.000Z');
  client.items.set(signupMarkerKey(IDENTITY), { pk: signupMarkerKey(IDENTITY), verifiedAt });
  assert.equal(await store.recordVerification(IDENTITY, verifiedAt), false);
  assert.equal(client.calls.filter(({ command }) => command instanceof GetCommand).length, 1);
});

test('an ambiguous transaction result confirms a committed marker without retrying or rolling back', async () => {
  const { client, store } = makeStore();
  const verifiedAt = Date.parse('2026-12-07T12:00:00.000Z');
  const ambiguous = new Error('provider receipt lost');
  ambiguous.name = 'UnknownTransportError';
  client.items.set(signupMarkerKey(IDENTITY), { pk: signupMarkerKey(IDENTITY), verifiedAt });
  client.failNext(ambiguous);
  assert.equal(await store.recordVerification(IDENTITY, verifiedAt), false);
  assert.equal(client.calls.filter(({ command }) => command instanceof GetCommand).length, 1);
  assert.equal(client.items.get(signupDayKey(verifiedAt)), undefined,
    'confirmation never claims to have rolled back or reconstructed a missing day counter');
});

test('real transaction failures are sanitized and do not claim rollback', async () => {
  const { client, store } = makeStore();
  const failure = new Error('raw Dynamo detail with private identity');
  client.failNext(failure);
  await assert.rejects(store.recordVerification(IDENTITY, Date.parse('2026-12-07T12:00:00.000Z')), (error) => {
    assert.notEqual(error, failure);
    assert.equal(error.message, 'signup history storage unavailable');
    assert.equal(error.cause, undefined);
    return true;
  });
  assert.equal(client.items.size, 0);
});

test('handler captures only verified self-signup confirmations and leaves reset revocation unchanged', async () => {
  const resetCalls = [];
  const signupCalls = [];
  const handler = createPasswordResetHandler({
    store: { advanceAuthBoundary: async (...args) => resetCalls.push(args) },
    signupHistory: { recordVerification: async (...args) => signupCalls.push(args) },
    issuer: IDENTITY.issuer,
    now: () => Date.parse('2026-12-07T12:00:00.123Z'),
  });

  await handler(EVENT);
  await handler({ ...EVENT, request: { userAttributes: { ...EVENT.request.userAttributes, email_verified: true } } });
  await handler({ ...EVENT, request: { userAttributes: { ...EVENT.request.userAttributes, email_verified: 'false' } } });
  await handler({ ...EVENT, request: { userAttributes: { ...EVENT.request.userAttributes, email_verified: undefined } } });
  await handler({ ...EVENT, triggerSource: 'PostConfirmation_ConfirmForgotPassword' });
  await assert.rejects(handler({ ...EVENT, userPoolId: 'us-west-2_other' }), /invalid Cognito/u);
  await assert.rejects(handler({ ...EVENT, request: { userAttributes: { email_verified: 'true' } } }), /invalid Cognito/u);

  assert.equal(signupCalls.length, 2);
  assert.deepEqual(signupCalls[0], [IDENTITY, Date.parse('2026-12-07T12:00:00.123Z')]);
  assert.deepEqual(signupCalls[1], signupCalls[0]);
  assert.equal(resetCalls.length, 1);
  assert.deepEqual(resetCalls[0], [IDENTITY, Date.parse('2026-12-07T12:00:00.123Z')]);
});

test('signup storage failures reach Cognito without exposing provider details', async () => {
  const handler = createPasswordResetHandler({
    store: { advanceAuthBoundary: async () => {} },
    signupHistory: { recordVerification: async () => { throw new Error('private identity and table detail'); } },
    issuer: IDENTITY.issuer,
  });
  await assert.rejects(handler(EVENT), (error) => {
    assert.equal(error.message, 'signup history storage unavailable');
    assert.doesNotMatch(error.message, /private|identity|table/iu);
    return true;
  });
});
