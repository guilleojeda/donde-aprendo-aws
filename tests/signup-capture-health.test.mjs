import assert from 'node:assert/strict';
import test from 'node:test';
import { GetMetricStatisticsCommand } from '@aws-sdk/client-cloudwatch';
import {
  createSignupHealthReader,
} from '../src/lib/signup-capture-health.mjs';

const AS_OF = '2026-12-07T12:00:00.000Z';
const START = '2026-12-03';
const END = '2026-12-07';
const DAY_MS = 86_400_000;

function metricResponse(datapoints = []) {
  return { Datapoints: datapoints, Label: 'fixed' };
}

function dateAt(day, hour = 0) {
  return new Date(`${day}T${String(hour).padStart(2, '0')}:00:00.000Z`);
}

function makeClient(responses = {}) {
  const calls = [];
  return {
    calls,
    async send(command, options) {
      assert.ok(command instanceof GetMetricStatisticsCommand);
      calls.push({ command, options });
      return responses[command.input.MetricName] ?? metricResponse();
    },
  };
}

test('health reads exactly fixed Lambda Errors and Throttles statistics', async () => {
  const client = makeClient({ Errors: metricResponse(), Throttles: metricResponse() });
  const reader = createSignupHealthReader({ client, region: 'us-east-1' });
  const result = await reader.read({ start: START, end: END, asOf: AS_OF });

  assert.deepEqual(result, {
    gaps: [],
    availableFrom: '2025-09-09',
    checkedThrough: '2026-12-07T11:45:00.000Z',
  });
  assert.equal(client.calls.length, 2);
  assert.deepEqual(client.calls.map(({ command }) => command.input.MetricName).sort(), ['Errors', 'Throttles']);
  for (const { command, options } of client.calls) {
    assert.deepEqual(command.input, {
      Namespace: 'AWS/Lambda',
      MetricName: command.input.MetricName,
      Dimensions: [{ Name: 'FunctionName', Value: 'donde-aprendo-aws-password-reset' }],
      StartTime: dateAt('2026-12-02'),
      EndTime: new Date('2026-12-07T11:45:00.000Z'),
      Period: 86_400,
      Statistics: ['Sum'],
    });
    assert.ok(options.abortSignal);
  }
});

test('positive Errors or Throttles mark whole neighboring UTC days conservatively', async () => {
  const client = makeClient({
    Errors: metricResponse([{ Timestamp: dateAt('2026-12-04', 0), Sum: 1 }]),
    Throttles: metricResponse([{ Timestamp: dateAt('2026-12-05', 0), Sum: 2 }]),
  });
  const reader = createSignupHealthReader({ client, region: 'us-east-1' });
  const result = await reader.read({ start: START, end: END, asOf: AS_OF });

  assert.deepEqual(result.gaps, [{
    start: '2026-12-03T00:00:00.000Z',
    end: '2026-12-07T00:00:00.000Z',
  }]);
});

test('missing datapoints mean no emitted health errors, not proof that the function ran', async () => {
  const client = makeClient({ Errors: metricResponse(), Throttles: metricResponse() });
  const reader = createSignupHealthReader({ client, region: 'us-east-1' });
  const result = await reader.read({ start: START, end: END, asOf: AS_OF });
  assert.deepEqual(result.gaps, []);
});

test('malformed or truncated provider results fail with a sanitized error', async () => {
  const malformed = makeClient({ Errors: { Datapoints: [{ Timestamp: 'not-a-date', Sum: 1 }] } });
  await assert.rejects(createSignupHealthReader({ client: malformed }).read({
    start: START, end: END, asOf: AS_OF,
  }), (error) => {
    assert.equal(error.message, 'signup capture health unavailable');
    assert.equal(error.cause, undefined);
    return true;
  });

  const truncated = makeClient({ Errors: { Datapoints: 'truncated' } });
  await assert.rejects(createSignupHealthReader({ client: truncated }).read({
    start: START, end: END, asOf: AS_OF,
  }), /signup capture health unavailable/u);
});

test('AWS errors are sanitized failures without raw results', async () => {
  const failure = new Error('raw function name and account details');
  const client = {
    async send() { throw failure; },
  };
  await assert.rejects(createSignupHealthReader({ client }).read({ start: START, end: END, asOf: AS_OF }), (error) => {
    assert.equal(error.message, 'signup capture health unavailable');
    assert.doesNotMatch(error.message, /raw|function|account/iu);
    assert.equal(error.cause, undefined);
    return true;
  });
});

test('retention, delay, and range bounds limit provider work', async () => {
  const client = makeClient();
  const reader = createSignupHealthReader({ client });
  const retentionStart = new Date(Date.parse(AS_OF) - (
    455 - 1
  ) * DAY_MS);
  retentionStart.setUTCHours(0, 0, 0, 0);
  const result = await reader.read({
    start: '2025-01-01', end: '2025-10-01', asOf: AS_OF,
  });
  assert.equal(result.availableFrom, retentionStart.toISOString().slice(0, 10));
  assert.equal(result.checkedThrough, new Date(Date.parse(AS_OF) - 15 * 60 * 1_000).toISOString());
  assert.equal(client.calls.length, 2);
  for (const { command } of client.calls) {
    assert.equal(command.input.StartTime.toISOString(), retentionStart.toISOString());
    assert.equal(command.input.EndTime.toISOString(), '2025-10-02T00:00:00.000Z');
  }
});

test('provider calls receive a bounded abort signal and failures stay sanitized', async () => {
  let seenSignal;
  const client = {
    async send(_command, options) {
      seenSignal = options.abortSignal;
      throw new Error('raw CloudWatch details');
    },
  };
  await assert.rejects(createSignupHealthReader({ client }).read({ start: START, end: END, asOf: AS_OF }), (error) => {
    assert.equal(error.message, 'signup capture health unavailable');
    assert.equal(error.cause, undefined);
    return true;
  });
  assert.ok(seenSignal instanceof AbortSignal);
});

test('an already-aborted caller signal fails before provider work', async () => {
  const client = makeClient();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(createSignupHealthReader({ client }).read({
    start: START, end: END, asOf: AS_OF, signal: controller.signal,
  }), /signup capture health unavailable/u);
  assert.equal(client.calls.length, 0);
});

test('invalid ranges and missing input are rejected before provider work', async () => {
  const client = makeClient();
  const reader = createSignupHealthReader({ client });
  await assert.rejects(reader.read({ start: '2026-12-07', end: '2026-12-07', asOf: AS_OF }), /range/u);
  await assert.rejects(reader.read({ start: '2026-12-01', end: '2026-12-02', asOf: 'invalid' }), /asOf/u);
  assert.equal(client.calls.length, 0);
});
