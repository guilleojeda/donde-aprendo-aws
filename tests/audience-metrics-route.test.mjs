import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createRequire } from 'node:module';
import { BatchGetCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import { GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { ListUsersCommand } from '@aws-sdk/client-cognito-identity-provider';

const moduleResult = await import('../src/lib/audience-metrics.mjs').then(
  (value) => ({ value }),
  (error) => ({ error }),
);
const require = createRequire(import.meta.url);

function api() {
  assert.equal(moduleResult.error, undefined,
    `Falta implementar el lector privado de audiencia: ${moduleResult.error?.message}`);
  assert.equal(typeof moduleResult.value.createAudienceMetricsHandler, 'function');
  return moduleResult.value.createAudienceMetricsHandler;
}

const NOW = '2024-03-01T12:00:00.000Z';
const STARTED = '2024-01-01T00:00:00.000Z';

function request(path = '/api/internal/audience-metrics/?start=2024-02-28&end=2024-03-01', {
  method = 'GET',
  key = 'fixture-api-key',
} = {}) {
  const headers = key === undefined || key === null ? {} : { 'x-api-key': key };
  return new Request(`https://dondeaprendoaws.com${path}`, { method, headers });
}

function fixture(overrides = {}) {
  const calls = { days: [], coverage: 0, inventory: [] };
  const defaults = {
    async readSecret() { return 'fixture-api-key'; },
    async readCoverage() {
      calls.coverage += 1;
      return { startedAt: STARTED };
    },
    async readDailyRecords({ dates }) {
      calls.days.push([...dates]);
      return new Map([
        ['2024-02-29', { signupCount: 4 }],
      ]);
    },
    async countVerifiedUsers({ page }) {
      calls.inventory.push(page);
      return page === 1 ? { count: 2, nextToken: undefined } : { count: 0 };
    },
    now: () => Date.parse(NOW),
  };
  const handler = api()({ ...defaults, ...overrides });
  return { handler, calls };
}

test('private audience reads require the API key before any data dependency', async () => {
  let reads = 0;
  const { handler } = fixture({
    readSecret: async () => { reads += 1; return 'fixture-api-key'; },
    readCoverage: async () => { reads += 1; return { startedAt: STARTED }; },
    readDailyRecords: async () => { reads += 1; return new Map(); },
    countVerifiedUsers: async () => { reads += 1; return { count: 0 }; },
  });

  const missing = await handler(request('/api/internal/audience-metrics/?start=2024-02-28&end=2024-03-01', { key: null }));
  assert.equal(missing.status, 401);
  assert.deepEqual(await missing.json(), { error: 'UNAUTHORIZED' });
  assert.equal(reads, 0, 'a missing credential is rejected before any SDK call');

  const invalid = await handler(request('/api/internal/audience-metrics/?start=2024-02-28&end=2024-03-01', { key: 'wrong' }));
  assert.equal(invalid.status, 401);
  assert.deepEqual(await invalid.json(), { error: 'UNAUTHORIZED' });
  assert.equal(reads, 1);
});

test('audience response distinguishes complete zero, exact daily counts, partial observations and unknown history', async () => {
  const { handler, calls } = fixture({
    now: () => Date.parse('2024-03-01T12:00:00.000Z'),
    readCoverage: async () => ({ startedAt: '2024-02-28T12:00:00.000Z' }),
    readDailyRecords: async () => new Map([
      ['2024-02-28', { signupCount: 3 }],
      ['2024-02-29', { signupCount: 4 }],
      ['2024-03-01', { signupCount: 1 }],
    ]),
    countVerifiedUsers: async () => ({ count: 7 }),
  });

  const response = await handler(request('/api/internal/audience-metrics/?start=2024-02-27&end=2024-03-02'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const payload = await response.json();
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.reportingTimezone, 'UTC');
  assert.deepEqual(payload.range, { start: '2024-02-27', end: '2024-03-02' });
  assert.equal(payload.generatedAt, '2024-03-01T12:00:00.000Z');
  assert.equal(payload.inventory.verifiedCount, 7);
  assert.equal(payload.inventory.observedAt, payload.generatedAt);
  assert.deepEqual(payload.daily, [
    { date: '2024-02-27', status: 'unknown', count: null },
    {
      date: '2024-02-28', status: 'partial', observedCount: 3,
      observedFrom: '2024-02-28T12:00:00.000Z', observedUntil: '2024-02-29T00:00:00.000Z',
      observedIntervals: [{ start: '2024-02-28T12:00:00.000Z', end: '2024-02-29T00:00:00.000Z' }],
    },
    { date: '2024-02-29', status: 'complete', count: 4 },
    { date: '2024-03-01', status: 'partial', observedCount: 1,
      observedFrom: '2024-03-01T00:00:00.000Z', observedUntil: '2024-03-01T12:00:00.000Z',
      observedIntervals: [{ start: '2024-03-01T00:00:00.000Z', end: '2024-03-01T12:00:00.000Z' }] },
  ]);
  assert.deepEqual(payload.coverage.partialIntervals, [
    { date: '2024-02-28', observedFrom: '2024-02-28T12:00:00.000Z', observedUntil: '2024-02-29T00:00:00.000Z', observedIntervals: [{ start: '2024-02-28T12:00:00.000Z', end: '2024-02-29T00:00:00.000Z' }] },
    { date: '2024-03-01', observedFrom: '2024-03-01T00:00:00.000Z', observedUntil: '2024-03-01T12:00:00.000Z', observedIntervals: [{ start: '2024-03-01T00:00:00.000Z', end: '2024-03-01T12:00:00.000Z' }] },
  ]);
  assert.equal(calls.days.length, 0, 'the fixture override replaces the default recorder');
});

test('only fully covered days may report a known zero', async () => {
  const { handler } = fixture({
    readCoverage: async () => ({ startedAt: STARTED }),
    readDailyRecords: async () => new Map(),
  });
  const response = await handler(request('/api/internal/audience-metrics/?start=2024-02-28&end=2024-03-01'));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).daily, [
    { date: '2024-02-28', status: 'complete', count: 0 },
    { date: '2024-02-29', status: 'complete', count: 0 },
  ]);
});

test('a positive record before reliable coverage remains a lower bound, never a complete total', async () => {
  const { handler } = fixture({
    now: () => Date.parse('2024-03-02T12:00:00.000Z'),
    readCoverage: async () => ({ startedAt: '2024-03-01T00:00:00.000Z' }),
    readDailyRecords: async () => new Map([['2024-02-29', { signupCount: 3 }]]),
    countVerifiedUsers: async () => ({ count: 1 }),
  });
  const response = await handler(request('/api/internal/audience-metrics/?start=2024-02-29&end=2024-03-01'));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).daily, [
    { date: '2024-02-29', status: 'unknown', count: null, observedCount: 3 },
  ]);
});

test('request validation rejects unsupported methods, duplicate or unknown parameters, invalid dates and oversized ranges', async () => {
  const { handler, calls } = fixture();
  for (const [path, method] of [
    ['/api/internal/audience-metrics/?start=2024-02-28&end=2024-03-01&end=2024-03-02', 'GET'],
    ['/api/internal/audience-metrics/?start=2024-02-28&end=2024-03-01&debug=1', 'GET'],
    ['/api/internal/audience-metrics/?start=2024-02-30&end=2024-03-01', 'GET'],
    ['/api/internal/audience-metrics/?start=2024-03-01&end=2024-02-28', 'GET'],
    ['/api/internal/audience-metrics/?start=2024-01-01&end=2025-01-02', 'GET'],
  ]) {
    const response = await handler(request(path, { method }));
    assert.equal(response.status, 400, path);
    assert.deepEqual(await response.json(), { error: 'INVALID_REQUEST' });
  }
  const method = await handler(request('/api/internal/audience-metrics/?start=2024-02-28&end=2024-03-01', { method: 'POST' }));
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('allow'), 'GET');
  assert.equal(calls.coverage, 0);
});

test('dependency failures are private sanitized responses', async () => {
  const failure = new Error('raw table, secret and user details must not escape');
  const { handler } = fixture({ readDailyRecords: async () => { throw failure; } });
  const response = await handler(request());
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'SERVICE_UNAVAILABLE' });
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
});

test('Cognito issuer validation yields only the exact user-pool identity', async () => {
  assert.equal(typeof moduleResult.value.parseCognitoIssuer, 'function');
  assert.deepEqual(moduleResult.value.parseCognitoIssuer(
    'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_Example',
  ), { region: 'us-east-1', userPoolId: 'us-east-1_Example' });
  for (const issuer of [
    '', 'http://cognito-idp.us-east-1.amazonaws.com/us-east-1_Example',
    'https://cognito-idp.us-east-1.amazonaws.com/us-west-2_Example',
    'https://example.test/us-east-1_Example',
    'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_Example/extra',
  ]) {
    assert.throws(() => moduleResult.value.parseCognitoIssuer(issuer), /invalid Cognito issuer/u);
  }
});

test('inventory pagination is bounded and does not request optional Cognito attributes', async () => {
  assert.equal(typeof moduleResult.value.createCognitoInventoryReader, 'function');
  const calls = [];
  const reader = moduleResult.value.createCognitoInventoryReader({
    userPoolId: 'us-east-1_Example',
    listUsers: async (input) => {
      calls.push(input);
      return input.PaginationToken
        ? { Users: [
          { Username: 'verified-2', Attributes: [{ Name: 'email_verified', Value: 'true' }] },
          { Username: 'unverified', Attributes: [{ Name: 'email_verified', Value: 'false' }] },
        ] }
        : { Users: [
          { Username: 'verified-1', Attributes: [{ Name: 'email_verified', Value: 'true' }] },
          { Username: 'disabled-verified', Enabled: false, Attributes: [{ Name: 'email_verified', Value: 'true' }] },
        ], PaginationToken: 'next' };
    },
  });
  assert.equal(await reader(), 3);
  assert.deepEqual(calls[0], {
    UserPoolId: 'us-east-1_Example',
    Limit: 60,
  });
  assert.deepEqual(calls[1], {
    UserPoolId: 'us-east-1_Example',
    Limit: 60,
    PaginationToken: 'next',
  });
});

test('the AWS data source uses projected private reads and passes abort signals to each provider', async () => {
  assert.equal(typeof moduleResult.value.createAudienceMetricsDataSource, 'function');
  const ddbCalls = [];
  const secretCalls = [];
  const cognitoCalls = [];
  const healthCalls = [];
  const signal = new AbortController().signal;
  const ddbClient = {
    async send(command, options) {
      ddbCalls.push({ command, options });
      if (command instanceof GetCommand) return { Item: { pk: 'SIGNUP_COVERAGE', startedAt: STARTED } };
      assert.ok(command instanceof BatchGetCommand);
      return { Responses: { 'fixture-accounts': [] }, UnprocessedKeys: {} };
    },
  };
  const secretsClient = {
    async send(command, options) {
      secretCalls.push({ command, options });
      assert.ok(command instanceof GetSecretValueCommand);
      return { SecretString: 'fixture-api-key' };
    },
  };
  const cognitoClient = {
    async send(command, options) {
      cognitoCalls.push({ command, options });
      assert.ok(command instanceof ListUsersCommand);
      return { Users: [] };
    },
  };
  const source = moduleResult.value.createAudienceMetricsDataSource({
    tableName: 'fixture-accounts',
    issuer: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_Example',
    ddbClient,
    secretsClient,
    cognitoClient,
    healthReader: {
      async read(input) {
        healthCalls.push(input);
        return {
          availableFrom: '2024-01-01',
          checkedThrough: '2024-03-01T00:00:00.000Z',
          gaps: [],
        };
      },
    },
  });
  assert.equal(await source.readSecret({ signal }), 'fixture-api-key');
  assert.deepEqual(await source.readCoverage({ signal }), { pk: 'SIGNUP_COVERAGE', startedAt: STARTED });
  assert.deepEqual(await source.readDailyRecords({ dates: ['2024-02-29'], signal }), new Map());
  assert.equal(await source.countVerifiedUsers({ signal }), 0, 'an empty provider page is a valid zero');
  assert.deepEqual(await source.readHealth({ start: '2024-02-29', end: '2024-03-01', asOf: NOW, signal }), {
    availableFrom: '2024-01-01',
    checkedThrough: '2024-03-01T00:00:00.000Z',
    gaps: [],
  });
  assert.equal(secretCalls[0].command.input.SecretId, 'donde-aprendo-aws/audience-metrics/api-key');
  assert.equal(secretCalls[0].options.abortSignal, signal);
  assert.equal(ddbCalls[0].options.abortSignal, signal);
  assert.equal(ddbCalls[1].options.abortSignal, signal);
  assert.equal(ddbCalls[0].command.input.ProjectionExpression, '#startedAt, #gaps, #reviewedThrough');
  assert.deepEqual(healthCalls[0], {
    start: '2024-02-29', end: '2024-03-01', asOf: NOW, signal,
  });
  const productionSource = moduleResult.value.createAudienceMetricsDataSource({
    tableName: 'fixture-accounts',
    issuer: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_Example',
    ddbClient,
    secretsClient,
    cognitoClient,
  });
  assert.equal(typeof productionSource.readHealth, 'function', 'the production source wires capture health by default');
  assert.deepEqual(cognitoCalls[0].command.input, {
    UserPoolId: 'us-east-1_Example',
    Limit: 60,
  });
  assert.ok(cognitoCalls[0].options.abortSignal instanceof AbortSignal);
});

test('inventory fails closed for repeated pagination tokens and duplicate users', async () => {
  const create = moduleResult.value.createCognitoInventoryReader;
  let repeatedTokenCalls = 0;
  await assert.rejects(create({
    userPoolId: 'us-east-1_Example',
    listUsers: async () => ({
      Users: [{ Username: `user-${repeatedTokenCalls += 1}`, Attributes: [] }],
      PaginationToken: 'same',
    }),
    maxPages: 4,
  })(), /pagination token/u);
  await assert.rejects(create({
    userPoolId: 'us-east-1_Example',
    listUsers: async () => ({ Users: [{ Username: 'one', Attributes: [] }], PaginationToken: 'next' }),
    maxPages: 1,
  })(), /page bound/u);
  await assert.rejects(create({
    userPoolId: 'us-east-1_Example',
    listUsers: async () => ({ Users: [
      { Username: 'one', Attributes: [] },
      { Username: 'one', Attributes: [] },
    ] }),
  })(), /duplicate Cognito user/u);
});

test('a day split by an operational gap exposes disjoint observed intervals', async () => {
  const { handler } = fixture({
    now: () => Date.parse('2024-03-01T23:00:00.000Z'),
    readCoverage: async () => ({
      startedAt: '2024-03-01T00:00:00.000Z',
      gaps: [{ start: '2024-03-01T08:00:00.000Z', end: '2024-03-01T12:00:00.000Z' }],
    }),
    readDailyRecords: async () => new Map([['2024-03-01', { signupCount: 2 }]]),
    countVerifiedUsers: async () => ({ count: 1 }),
  });
  const response = await handler(request('/api/internal/audience-metrics/?start=2024-03-01&end=2024-03-02'));
  assert.equal(response.status, 200);
  const { daily } = await response.json();
  assert.deepEqual(daily[0].observedIntervals, [
    { start: '2024-03-01T00:00:00.000Z', end: '2024-03-01T08:00:00.000Z' },
    { start: '2024-03-01T12:00:00.000Z', end: '2024-03-01T23:00:00.000Z' },
  ]);
});

test('capture health bounds older history, merges incidents, and leaves a positive old record as a lower bound', async () => {
  const healthCalls = [];
  const { handler } = fixture({
    now: () => Date.parse('2024-03-02T12:00:00.000Z'),
    readCoverage: async () => ({ startedAt: '2024-02-28T00:00:00.000Z' }),
    readHealth: async (input) => {
      healthCalls.push(input);
      return {
        availableFrom: '2024-03-01',
        checkedThrough: '2024-03-02T00:00:00.000Z',
        gaps: [{ start: '2024-03-01T08:00:00.000Z', end: '2024-03-01T12:00:00.000Z' }],
      };
    },
    readDailyRecords: async () => new Map([
      ['2024-02-29', { signupCount: 3 }],
      ['2024-03-01', { signupCount: 2 }],
    ]),
    countVerifiedUsers: async () => ({ count: 1 }),
  });
  const response = await handler(request('/api/internal/audience-metrics/?start=2024-02-29&end=2024-03-02'));
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(healthCalls, [{
    start: '2024-02-29', end: '2024-03-02', asOf: '2024-03-02T12:00:00.000Z', signal: healthCalls[0].signal,
  }]);
  assert.deepEqual(payload.daily[0], { date: '2024-02-29', status: 'unknown', count: null, observedCount: 3 });
  assert.equal(payload.daily[1].status, 'partial');
  assert.deepEqual(payload.daily[1].observedIntervals, [
    { start: '2024-03-01T00:00:00.000Z', end: '2024-03-01T08:00:00.000Z' },
    { start: '2024-03-01T12:00:00.000Z', end: '2024-03-02T00:00:00.000Z' },
  ]);
  assert.deepEqual(payload.coverage.health, {
    availableFrom: '2024-03-01T00:00:00.000Z',
    checkedThrough: '2024-03-02T00:00:00.000Z',
  });
});

test('operator-reviewed coverage can bridge older automatic health history, while health failures are 503', async () => {
  const reviewedFixture = fixture({
    now: () => Date.parse('2024-03-02T12:00:00.000Z'),
    readCoverage: async () => ({
      startedAt: '2024-02-28T00:00:00.000Z',
      reviewedThrough: '2024-03-01T00:00:00.000Z',
    }),
    readHealth: async () => ({
      availableFrom: '2024-03-01',
      checkedThrough: '2024-03-02T00:00:00.000Z',
      gaps: [],
    }),
    readDailyRecords: async () => new Map(),
    countVerifiedUsers: async () => ({ count: 0 }),
  });
  const bridged = await reviewedFixture.handler(request('/api/internal/audience-metrics/?start=2024-02-29&end=2024-03-01'));
  assert.equal(bridged.status, 200);
  assert.deepEqual((await bridged.json()).daily, [{ date: '2024-02-29', status: 'complete', count: 0 }]);

  const failed = fixture({ readHealth: async () => { throw new Error('cloudwatch unavailable'); } });
  const failure = await failed.handler(request());
  assert.equal(failure.status, 503);
});

test('an open-ended operator incident is preserved when merged with a finite health gap', async () => {
  const { handler } = fixture({
    now: () => Date.parse('2024-03-02T12:00:00.000Z'),
    readCoverage: async () => ({
      startedAt: '2024-03-01T00:00:00.000Z',
      gaps: [{ start: '2024-03-01T20:00:00.000Z', end: null }],
    }),
    readHealth: async () => ({
      availableFrom: '2024-03-01',
      checkedThrough: '2024-03-02T00:00:00.000Z',
      gaps: [{ start: '2024-03-01T08:00:00.000Z', end: '2024-03-01T21:00:00.000Z' }],
    }),
    readDailyRecords: async () => new Map(),
    countVerifiedUsers: async () => ({ count: 0 }),
  });
  const response = await handler(request('/api/internal/audience-metrics/?start=2024-03-01&end=2024-03-02'));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).coverage.gaps, [{
    start: '2024-03-01T08:00:00.000Z', end: null,
  }]);
});

test('the documented schema validates both the sanitized example and a real response', async () => {
  const [schemaText, exampleText] = await Promise.all([
    readFile(new URL('../docs/intent/audience-metrics.schema.json', import.meta.url), 'utf8'),
    readFile(new URL('../docs/intent/audience-metrics.example.json', import.meta.url), 'utf8'),
  ]);
  const schema = JSON.parse(schemaText);
  const example = JSON.parse(exampleText);
  const Ajv2020 = require('ajv/dist/2020.js');
  const validate = new Ajv2020({ strict: false }).compile(schema);
  assert.equal(validate(example), true, JSON.stringify(validate.errors));
  const { handler } = fixture({
    readCoverage: async () => ({ startedAt: STARTED }),
    readDailyRecords: async () => new Map([['2024-02-29', { signupCount: 2 }]]),
    countVerifiedUsers: async () => ({ count: 1 }),
  });
  const response = await handler(request('/api/internal/audience-metrics/?start=2024-02-29&end=2024-03-01'));
  const payload = await response.json();
  assert.equal(payload.coverage.olderDailyTotals, 'unavailable');
  assert.equal(payload.accountLanguage, 'unassigned');
  assert.equal(validate(payload), true, JSON.stringify(validate.errors));
});

test('inventory can fall after deletion without changing the durable gross daily series', async () => {
  let inventory = 3;
  let dailyReads = 0;
  const { handler } = fixture({
    readDailyRecords: async () => {
      dailyReads += 1;
      return new Map([['2024-02-29', { signupCount: 2 }]]);
    },
    countVerifiedUsers: async () => ({ count: inventory }),
  });
  const first = await handler(request('/api/internal/audience-metrics/?start=2024-02-29&end=2024-03-01'));
  inventory = 2;
  const second = await handler(request('/api/internal/audience-metrics/?start=2024-02-29&end=2024-03-01'));
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const firstPayload = await first.json();
  const secondPayload = await second.json();
  assert.equal(firstPayload.inventory.verifiedCount, 3);
  assert.equal(secondPayload.inventory.verifiedCount, 2);
  assert.deepEqual(firstPayload.daily, secondPayload.daily);
  assert.equal(firstPayload.daily[0].count, 2);
  assert.equal(dailyReads, 2);
});
