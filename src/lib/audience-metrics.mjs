import { timingSafeEqual } from 'node:crypto';
import { CognitoIdentityProviderClient, ListUsersCommand } from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchGetCommand, DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { audienceMethodNotAllowed } from './private-response.mjs';
import { signupDayKey } from './signup-history.mjs';

export const AUDIENCE_METRICS_SCHEMA_VERSION = 1;
export const AUDIENCE_METRICS_API_KEY_SECRET_NAME = 'donde-aprendo-aws/audience-metrics/api-key';
export const AUDIENCE_METRICS_ROUTE = '/api/internal/audience-metrics/';
export const MAX_AUDIENCE_RANGE_DAYS = 366;
export const MAX_COGNITO_INVENTORY_PAGES = 1_000;
export const MAX_COGNITO_PAGE_SIZE = 60;
export const COGNITO_READ_TIMEOUT_MS = 5_000;
export const AUDIENCE_REPORT_TIMEOUT_MS = 10_000;
export const MAX_BATCH_GET_ATTEMPTS = 3;
export const AUTOMATIC_HEALTH_HISTORY_DAYS = 455;

const DAY_MS = 24 * 60 * 60 * 1_000;
const COVERAGE_KEY = 'SIGNUP_COVERAGE';
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const UTC_INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u;

class AudienceMetricsFailure extends Error {}

export function parseCognitoIssuer(issuer) {
  if (typeof issuer !== 'string' || issuer.length === 0) throw new TypeError('invalid Cognito issuer');
  let parsed;
  try {
    parsed = new URL(issuer);
  } catch {
    throw new TypeError('invalid Cognito issuer');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new TypeError('invalid Cognito issuer');
  }
  const hostname = parsed.hostname.toLowerCase();
  const match = /^cognito-idp\.([a-z0-9-]+)\.amazonaws\.com(?:\.cn)?$/u.exec(hostname);
  const userPoolId = parsed.pathname.startsWith('/') ? parsed.pathname.slice(1) : '';
  if (!match || !/^([a-z0-9-]+)_[A-Za-z0-9-]+$/u.test(userPoolId)
    || parsed.pathname !== `/${userPoolId}` || !userPoolId.startsWith(`${match[1]}_`)) {
    throw new TypeError('invalid Cognito issuer');
  }
  return { region: match[1], userPoolId };
}

function response(status, body, extraHeaders = {}) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders,
  });
  return new Response(JSON.stringify(body), { status, headers });
}

function invalidRequest() {
  return response(400, { error: 'INVALID_REQUEST' });
}

function serviceUnavailable() {
  return response(503, { error: 'SERVICE_UNAVAILABLE' });
}

function unauthorized() {
  return response(401, { error: 'UNAUTHORIZED' });
}

function parseDay(value) {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) throw new TypeError('invalid date');
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) {
    throw new TypeError('invalid date');
  }
  return { value, timestamp };
}

function parseRange(request) {
  const url = new URL(request.url);
  const keys = [...new Set(url.searchParams.keys())];
  if (keys.length !== 2 || !keys.includes('start') || !keys.includes('end')) throw new TypeError('invalid query');
  const starts = url.searchParams.getAll('start');
  const ends = url.searchParams.getAll('end');
  if (starts.length !== 1 || ends.length !== 1) throw new TypeError('invalid query');
  const start = parseDay(starts[0]);
  const end = parseDay(ends[0]);
  if (end.timestamp <= start.timestamp) throw new TypeError('invalid range');
  const days = (end.timestamp - start.timestamp) / DAY_MS;
  if (!Number.isSafeInteger(days) || days < 1 || days > MAX_AUDIENCE_RANGE_DAYS) throw new TypeError('range too large');
  return {
    start: start.value,
    end: end.value,
    startTimestamp: start.timestamp,
    endTimestamp: end.timestamp,
    dates: Array.from({ length: days }, (_, index) => new Date(start.timestamp + index * DAY_MS).toISOString().slice(0, 10)),
  };
}

function parseUtcInstant(value) {
  if (typeof value !== 'string' || !UTC_INSTANT_PATTERN.test(value)) throw new TypeError('invalid UTC instant');
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new TypeError('invalid UTC instant');
  return { timestamp, value: new Date(timestamp).toISOString() };
}

function normalizeCoverage(value, asOf) {
  if (value === undefined || value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AudienceMetricsFailure('invalid coverage');
  const startedAt = parseUtcInstant(value.startedAt);
  const rawGaps = value.gaps === undefined ? [] : value.gaps;
  if (!Array.isArray(rawGaps)) throw new AudienceMetricsFailure('invalid coverage gaps');
  const gaps = rawGaps.map((gap) => {
    if (!gap || typeof gap !== 'object' || Array.isArray(gap)) throw new AudienceMetricsFailure('invalid coverage gap');
    if (!Object.hasOwn(gap, 'start') || !Object.hasOwn(gap, 'end')) throw new AudienceMetricsFailure('invalid coverage gap');
    const start = parseUtcInstant(gap.start);
    let end = null;
    if (gap.end !== null) end = parseUtcInstant(gap.end);
    if (end && end.timestamp <= start.timestamp) throw new AudienceMetricsFailure('invalid coverage gap bounds');
    return { start: start.value, startTimestamp: start.timestamp, end: end?.value ?? null, endTimestamp: end?.timestamp ?? null };
  }).sort((left, right) => left.startTimestamp - right.startTimestamp);
  for (let index = 1; index < gaps.length; index += 1) {
    const previous = gaps[index - 1];
    const current = gaps[index];
    if (previous.endTimestamp === null || current.startTimestamp < previous.endTimestamp) {
      throw new AudienceMetricsFailure('overlapping coverage gaps');
    }
  }
  let reviewedThrough = null;
  if (value.reviewedThrough !== undefined) {
    reviewedThrough = parseUtcInstant(value.reviewedThrough);
    if (reviewedThrough.timestamp >= asOf) throw new AudienceMetricsFailure('invalid coverage review bound');
  }
  return {
    startedAt: startedAt.value,
    startedAtTimestamp: startedAt.timestamp,
    reviewedThrough: reviewedThrough?.value ?? null,
    reviewedThroughTimestamp: reviewedThrough?.timestamp ?? null,
    gaps,
  };
}

function normalizeHealth(value, asOf) {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.gaps)) {
    throw new AudienceMetricsFailure('invalid health result');
  }
  const availableFrom = DATE_PATTERN.test(value.availableFrom ?? '')
    ? parseDay(value.availableFrom)
    : parseUtcInstant(value.availableFrom);
  if (availableFrom.timestamp % DAY_MS !== 0) throw new AudienceMetricsFailure('invalid health history start');
  const checkedThrough = parseUtcInstant(value.checkedThrough);
  if (checkedThrough.timestamp > asOf) throw new AudienceMetricsFailure('invalid health bound');
  const gaps = value.gaps.map((gap) => {
    if (!gap || typeof gap !== 'object' || Array.isArray(gap)) throw new AudienceMetricsFailure('invalid health gap');
    const start = parseUtcInstant(gap.start);
    const end = parseUtcInstant(gap.end);
    if (end.timestamp <= start.timestamp) throw new AudienceMetricsFailure('invalid health gap bounds');
    return { start: start.value, startTimestamp: start.timestamp, end: end.value, endTimestamp: end.timestamp };
  });
  return {
    availableFrom: iso(availableFrom.timestamp),
    availableFromTimestamp: availableFrom.timestamp,
    checkedThrough: checkedThrough.value,
    checkedThroughTimestamp: checkedThrough.timestamp,
    gaps: mergeGaps(gaps),
  };
}

function mergeGaps(gaps) {
  const sorted = [...gaps].sort((left, right) => left.startTimestamp - right.startTimestamp);
  const merged = [];
  for (const gap of sorted) {
    const previous = merged.at(-1);
    if (previous?.endTimestamp === null) continue;
    if (!previous || gap.startTimestamp > previous.endTimestamp) {
      merged.push({ ...gap });
    } else if (gap.endTimestamp === null || gap.endTimestamp > previous.endTimestamp) {
      previous.endTimestamp = gap.endTimestamp;
      previous.end = gap.end;
    }
  }
  return merged;
}

function coverageWithHealth(coverage, health) {
  if (!coverage || !health) return coverage;
  return { ...coverage, health, gaps: mergeGaps([...coverage.gaps, ...health.gaps]) };
}

function coverageIntervalsForDay(dayStart, dayEnd, asOf, coverage) {
  if (!coverage) return [];
  const observedStart = Math.max(dayStart, coverage.startedAtTimestamp);
  const observedEnd = Math.min(dayEnd, asOf);
  if (observedEnd <= observedStart) return [];
  const intervals = [];
  let cursor = observedStart;
  for (const gap of coverage.gaps) {
    const gapEnd = gap.endTimestamp ?? observedEnd;
    if (gapEnd <= cursor || gap.startTimestamp >= observedEnd) continue;
    if (gap.startTimestamp > cursor) intervals.push([cursor, Math.min(gap.startTimestamp, observedEnd)]);
    cursor = Math.max(cursor, gapEnd);
    if (cursor >= observedEnd) break;
  }
  if (cursor < observedEnd) intervals.push([cursor, observedEnd]);
  return intervals.filter(([start, end]) => end > start);
}

function healthIntervalsForDay(dayStart, dayEnd, asOf, coverage) {
  const health = coverage?.health;
  if (!health) return [[dayStart, Math.min(dayEnd, asOf)]];
  const intervals = [];
  const automaticStart = Math.max(dayStart, health.availableFromTimestamp);
  const automaticEnd = Math.min(dayEnd, asOf, health.checkedThroughTimestamp);
  if (automaticEnd > automaticStart) intervals.push([automaticStart, automaticEnd]);
  const reviewedEnd = coverage.reviewedThroughTimestamp === null
    ? null
    : Math.min(dayEnd, coverage.reviewedThroughTimestamp);
  if (reviewedEnd !== null) {
    const reviewedStart = dayStart;
    if (reviewedEnd > reviewedStart) intervals.push([reviewedStart, reviewedEnd]);
  }
  return intervals;
}

function intersectIntervals(left, right) {
  const intersections = [];
  for (const [leftStart, leftEnd] of left) {
    for (const [rightStart, rightEnd] of right) {
      const start = Math.max(leftStart, rightStart);
      const end = Math.min(leftEnd, rightEnd);
      if (end > start) intersections.push([start, end]);
    }
  }
  return intersections.sort((a, b) => a[0] - b[0]);
}

function hasGapInDay(dayStart, dayEnd, coverage) {
  return coverage.gaps.some((gap) => {
    const end = gap.endTimestamp ?? Number.POSITIVE_INFINITY;
    return gap.startTimestamp < dayEnd && end > dayStart;
  });
}

function iso(timestamp) {
  return new Date(timestamp).toISOString();
}

function dailyEntry(date, record, coverage, asOf) {
  const dayStart = parseDay(date).timestamp;
  const dayEnd = dayStart + DAY_MS;
  const count = record === undefined ? 0 : record;
  if (!Number.isSafeInteger(count) || count < 0) throw new AudienceMetricsFailure('invalid signup count');
  const intervals = intersectIntervals(
    coverageIntervalsForDay(dayStart, dayEnd, asOf, coverage),
    healthIntervalsForDay(dayStart, dayEnd, asOf, coverage),
  );
  if (intervals.length === 0) {
    return record !== undefined && count > 0
      ? { date, status: 'unknown', count: null, observedCount: count }
      : { date, status: 'unknown', count: null };
  }
  const healthComplete = !coverage?.health
    || (dayStart >= coverage.health.availableFromTimestamp
      && dayEnd <= coverage.health.checkedThroughTimestamp)
    || (coverage.reviewedThroughTimestamp !== null && dayEnd <= coverage.reviewedThroughTimestamp);
  const complete = coverage !== null
    && dayStart >= coverage.startedAtTimestamp
    && dayEnd <= asOf
    && !hasGapInDay(dayStart, dayEnd, coverage)
    && healthComplete;
  if (complete) return { date, status: 'complete', count };
  return {
    date,
    status: 'partial',
    observedCount: count,
    observedFrom: iso(intervals[0][0]),
    observedUntil: iso(intervals[intervals.length - 1][1]),
    observedIntervals: intervals.map(([start, end]) => ({ start: iso(start), end: iso(end) })),
  };
}

function normalizeDailyRecords(value, dates) {
  const expected = new Set(dates);
  const result = new Map();
  if (value instanceof Map) {
    for (const [date, record] of value.entries()) {
      if (!expected.has(date) || result.has(date)) throw new AudienceMetricsFailure('invalid daily records');
      const count = typeof record === 'number' ? record : record?.signupCount;
      if (!Number.isSafeInteger(count) || count < 0) throw new AudienceMetricsFailure('invalid signup count');
      result.set(date, count);
    }
    return result;
  }
  if (!Array.isArray(value)) throw new AudienceMetricsFailure('invalid daily records');
  for (const record of value) {
    const date = record?.date;
    if (!expected.has(date) || result.has(date)) throw new AudienceMetricsFailure('invalid daily records');
    if (!Number.isSafeInteger(record.signupCount) || record.signupCount < 0) throw new AudienceMetricsFailure('invalid signup count');
    result.set(date, record.signupCount);
  }
  return result;
}

function normalizeNow(value) {
  const timestamp = typeof value === 'function' ? value() : value;
  if (!Number.isFinite(timestamp) || timestamp < 0) throw new AudienceMetricsFailure('invalid clock');
  return { timestamp, value: iso(timestamp) };
}

function keysMatch(expected, supplied) {
  if (typeof expected !== 'string' || typeof supplied !== 'string' || supplied.length > 1024) return false;
  const left = Buffer.from(expected, 'utf8');
  const right = Buffer.from(supplied, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

function normalizeInventoryResult(value) {
  const count = typeof value === 'number' ? value : value?.count;
  if (!Number.isSafeInteger(count) || count < 0) throw new AudienceMetricsFailure('invalid inventory count');
  return count;
}

export function createAudienceMetricsHandler(options = {}) {
  let source;
  const getSource = () => {
    if (!source) {
      source = options.source ?? createAudienceMetricsDataSource({
        tableName: options.tableName ?? process.env.ACCOUNTS_TABLE,
        issuer: options.issuer ?? process.env.COGNITO_ISSUER,
        region: options.region ?? process.env.AWS_REGION,
        secretName: options.secretName,
        ddbClient: options.ddbClient,
        cognitoClient: options.cognitoClient,
        secretsClient: options.secretsClient,
        healthReader: options.healthReader,
        maxInventoryPages: options.maxInventoryPages,
        inventoryTimeoutMs: options.inventoryTimeoutMs,
        maxBatchGetAttempts: options.maxBatchGetAttempts,
      });
    }
    return source;
  };
  const readSecret = options.readSecret ?? (async (input) => getSource().readSecret(input));
  const readCoverage = options.readCoverage ?? (async (input) => getSource().readCoverage(input));
  const readDailyRecords = options.readDailyRecords ?? (async (input) => getSource().readDailyRecords(input));
  const countVerifiedUsers = options.countVerifiedUsers ?? (async (input) => getSource().countVerifiedUsers(input));
  const usesDefaultSource = !options.source && !options.readSecret && !options.readCoverage
    && !options.readDailyRecords && !options.countVerifiedUsers;
  const readHealth = options.readHealth
    ?? (typeof options.source?.readHealth === 'function'
      ? (input) => options.source.readHealth(input)
      : usesDefaultSource ? (input) => getSource().readHealth(input) : undefined);
  const now = options.now ?? Date.now;

  return async function audienceMetricsHandler(request) {
    if (!(request instanceof Request) || request.method !== 'GET') {
      return audienceMethodNotAllowed();
    }
    const suppliedKey = request.headers.get('x-api-key');
    if (typeof suppliedKey !== 'string' || suppliedKey.length === 0 || suppliedKey.length > 1024
      || /[\u0000-\u001F\u007F]/u.test(suppliedKey)) return unauthorized();
    let secret;
    try {
      secret = await withDeadline((signal) => readSecret({ signal }), options.secretTimeoutMs ?? COGNITO_READ_TIMEOUT_MS);
    } catch {
      return serviceUnavailable();
    }
    if (!keysMatch(secret, suppliedKey)) return unauthorized();
    let range;
    try {
      range = parseRange(request);
    } catch {
      return invalidRequest();
    }
    try {
      const result = await withDeadline(async (signal) => {
        const observationStarted = normalizeNow(now);
        const [rawCoverage, rawInventory] = await Promise.all([
          readCoverage({ signal }),
          countVerifiedUsers({ observedAt: observationStarted.value, signal }),
        ]);
        const coverage = normalizeCoverage(rawCoverage, observationStarted.timestamp);
        const healthStartTimestamp = coverage && Math.max(
          range.startTimestamp,
          coverage.startedAtTimestamp,
          coverage.reviewedThroughTimestamp ?? Number.NEGATIVE_INFINITY,
        );
        const healthStart = coverage && range.endTimestamp > healthStartTimestamp
          ? new Date(healthStartTimestamp).toISOString().slice(0, 10)
          : null;
        const rawHealth = healthStart && readHealth
          ? await readHealth({ start: healthStart, end: range.end, asOf: observationStarted.value, signal })
          : undefined;
        const health = normalizeHealth(rawHealth, observationStarted.timestamp);
        const reportedCoverage = coverageWithHealth(coverage, health);
        const records = normalizeDailyRecords(
          await readDailyRecords({ dates: range.dates, start: range.start, end: range.end, asOf: observationStarted.value, signal }),
          range.dates,
        );
        const observationEnded = normalizeNow(now);
        const daily = range.dates.map((date) => dailyEntry(date, records.get(date), reportedCoverage, observationStarted.timestamp));
        return { rawInventory, coverage: reportedCoverage, health, daily, observationStarted, observationEnded };
      }, options.reportTimeoutMs ?? AUDIENCE_REPORT_TIMEOUT_MS);
      const { rawInventory, coverage, health, daily, observationStarted, observationEnded } = result;
      const partialIntervals = daily
        .filter((entry) => entry.status === 'partial')
        .map(({ date, observedFrom, observedUntil, observedIntervals }) => ({
          date, observedFrom, observedUntil, observedIntervals,
        }));
      return response(200, {
        schemaVersion: AUDIENCE_METRICS_SCHEMA_VERSION,
        generatedAt: observationEnded.value,
        observationWindow: { startedAt: observationStarted.value, endedAt: observationEnded.value },
        reportingTimezone: 'UTC',
        accountLanguage: 'unassigned',
        range: { start: range.start, end: range.end },
        coverage: {
          earliestReliableAt: coverage?.startedAt ?? null,
          olderDailyTotals: 'unavailable',
          reviewedThrough: coverage?.reviewedThrough ?? null,
          health: health ? {
            availableFrom: health.availableFrom,
            checkedThrough: health.checkedThrough,
          } : null,
          partialIntervals,
          gaps: coverage?.gaps.map(({ start, end }) => ({ start, end })) ?? [],
        },
        daily,
        inventory: {
          verifiedCount: normalizeInventoryResult(rawInventory),
          observedAt: observationEnded.value,
          observedWindow: { startedAt: observationStarted.value, endedAt: observationEnded.value },
          consistency: 'eventual',
          includesDisabled: true,
          includesAdminCreated: true,
          includesTestAccounts: true,
          deletedExcluded: true,
        },
      });
    } catch {
      return serviceUnavailable();
    }
  };
}

export function createAudienceMetricsDataSource({
  tableName,
  issuer,
  region = process.env.AWS_REGION ?? 'us-east-1',
  secretName = AUDIENCE_METRICS_API_KEY_SECRET_NAME,
  ddbClient,
  cognitoClient,
  secretsClient,
  healthReader,
  maxInventoryPages = MAX_COGNITO_INVENTORY_PAGES,
  inventoryTimeoutMs = COGNITO_READ_TIMEOUT_MS,
  maxBatchGetAttempts = MAX_BATCH_GET_ATTEMPTS,
} = {}) {
  if (typeof tableName !== 'string' || tableName.trim() === '') throw new TypeError('accounts table is required');
  const { userPoolId } = parseCognitoIssuer(issuer);
  if (!Number.isSafeInteger(maxBatchGetAttempts) || maxBatchGetAttempts < 1) throw new TypeError('invalid batch bound');
  const documentClient = ddbClient ?? DynamoDBDocumentClient.from(new DynamoDBClient({ region }), {
    marshallOptions: { removeUndefinedValues: true },
  });
  const cognito = cognitoClient ?? new CognitoIdentityProviderClient({ region });
  const secrets = secretsClient ?? new SecretsManagerClient({ region });
  const source = {
    readSecret: createApiKeySecretReader({ client: secrets, secretName }),
    readCoverage: async ({ signal } = {}) => {
      const result = await documentClient.send(new GetCommand({
        TableName: tableName,
        Key: { pk: COVERAGE_KEY },
        ConsistentRead: true,
        ProjectionExpression: '#startedAt, #gaps, #reviewedThrough',
        ExpressionAttributeNames: {
          '#startedAt': 'startedAt', '#gaps': 'gaps', '#reviewedThrough': 'reviewedThrough',
        },
      }), { abortSignal: signal });
      return result.Item;
    },
    readDailyRecords: createDailyRecordsReader({ documentClient, tableName, maxBatchGetAttempts }),
    countVerifiedUsers: createCognitoInventoryReader({
      userPoolId,
      client: cognito,
      maxPages: maxInventoryPages,
      timeoutMs: inventoryTimeoutMs,
    }),
  };
  let defaultHealth = healthReader;
  source.readHealth = async (input) => {
    if (!defaultHealth) {
      const module = await import('./signup-capture-health.mjs');
      defaultHealth = module.createSignupHealthReader({ region });
    }
    return defaultHealth.read(input);
  };
  return source;
}

export function createApiKeySecretReader({ client, secretName = AUDIENCE_METRICS_API_KEY_SECRET_NAME } = {}) {
  if (!client || typeof client.send !== 'function') throw new TypeError('Secrets Manager client is required');
  return async function readApiKeySecret({ signal } = {}) {
    const result = await client.send(new GetSecretValueCommand({ SecretId: secretName }), { abortSignal: signal });
    if (typeof result.SecretString !== 'string' || result.SecretString.length === 0) {
      throw new AudienceMetricsFailure('secret is not a raw string');
    }
    return result.SecretString;
  };
}

export function createDailyRecordsReader({ documentClient, tableName, maxBatchGetAttempts = MAX_BATCH_GET_ATTEMPTS } = {}) {
  if (!documentClient || typeof documentClient.send !== 'function') throw new TypeError('DynamoDB client is required');
  return async function readDailyRecords({ dates, signal } = {}) {
    if (!Array.isArray(dates) || dates.length < 1 || dates.length > MAX_AUDIENCE_RANGE_DAYS) throw new TypeError('invalid daily range');
    const records = new Map();
    for (let offset = 0; offset < dates.length; offset += 100) {
      const expectedKeys = new Map(dates.slice(offset, offset + 100).map((date) => [signupDayKey(date), date]));
      let pending = [...expectedKeys.keys()].map((pk) => ({ pk }));
      for (let attempt = 0; attempt < maxBatchGetAttempts && pending.length > 0; attempt += 1) {
        const result = await documentClient.send(new BatchGetCommand({
          RequestItems: {
            [tableName]: {
              Keys: pending,
              ConsistentRead: true,
              ProjectionExpression: '#pk, #signupCount',
              ExpressionAttributeNames: { '#pk': 'pk', '#signupCount': 'signupCount' },
            },
          },
        }), { abortSignal: signal });
        if (!result || !result.Responses || !Array.isArray(result.Responses[tableName])) {
          throw new AudienceMetricsFailure('invalid daily response');
        }
        for (const item of result.Responses[tableName]) {
          const key = item?.pk;
          const date = expectedKeys.get(key);
          if (!date) throw new AudienceMetricsFailure('invalid daily key');
          if (records.has(date)) throw new AudienceMetricsFailure('duplicate daily record');
          records.set(date, { signupCount: item.signupCount });
        }
        pending = result.UnprocessedKeys?.[tableName]?.Keys ?? [];
      }
      if (pending.length > 0) throw new AudienceMetricsFailure('daily reads incomplete');
    }
    return records;
  };
}

export function createCognitoInventoryReader({
  userPoolId,
  client,
  listUsers,
  maxPages = MAX_COGNITO_INVENTORY_PAGES,
  timeoutMs = COGNITO_READ_TIMEOUT_MS,
} = {}) {
  if (typeof userPoolId !== 'string' || userPoolId.length === 0) throw new TypeError('user pool is required');
  if (!Number.isSafeInteger(maxPages) || maxPages < 1 || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError('invalid Cognito read bound');
  }
  if (!listUsers && (!client || typeof client.send !== 'function')) throw new TypeError('Cognito client is required');
  const requestPage = listUsers ?? ((input, { signal } = {}) => client.send(new ListUsersCommand(input), { abortSignal: signal }));
  if (typeof requestPage !== 'function') throw new TypeError('Cognito client is required');
  return async function countVerifiedUsers({ signal } = {}) {
    let token;
    let count = 0;
    const seenTokens = new Set();
    const seenUsers = new Set();
    for (let page = 1; page <= maxPages; page += 1) {
      const input = {
        UserPoolId: userPoolId,
        Limit: MAX_COGNITO_PAGE_SIZE,
        ...(token ? { PaginationToken: token } : {}),
      };
      const result = await withTimeout((providerSignal) => requestPage(input, { signal: providerSignal }), timeoutMs, signal);
      if (!result || !Array.isArray(result.Users)) throw new AudienceMetricsFailure('invalid Cognito page');
      for (const user of result.Users) {
        if (typeof user?.Username !== 'string' || user.Username.length === 0 || seenUsers.has(user.Username)) {
          throw new AudienceMetricsFailure('invalid or duplicate Cognito user');
        }
        seenUsers.add(user.Username);
        const verified = user?.Attributes?.some((attribute) => attribute?.Name === 'email_verified' && attribute?.Value === 'true');
        if (verified) count += 1;
      }
      token = result.PaginationToken;
      if (token === undefined || token === null || token === '') return count;
      if (typeof token !== 'string') throw new AudienceMetricsFailure('invalid Cognito pagination token');
      if (seenTokens.has(token)) throw new AudienceMetricsFailure('repeated Cognito pagination token');
      seenTokens.add(token);
    }
    throw new AudienceMetricsFailure('Cognito inventory exceeded page bound');
  };
}

async function withTimeout(task, timeoutMs, parentSignal) {
  const controller = new AbortController();
  const abortParent = () => controller.abort();
  if (parentSignal) {
    if (parentSignal.aborted) controller.abort();
    else parentSignal.addEventListener('abort', abortParent, { once: true });
  }
  let timer;
  try {
    const promise = Promise.resolve().then(() => task(controller.signal));
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new AudienceMetricsFailure('provider timeout'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    controller.abort();
    parentSignal?.removeEventListener('abort', abortParent);
  }
}

async function withDeadline(task, timeoutMs) {
  if (typeof task !== 'function' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new AudienceMetricsFailure('invalid report deadline');
  }
  const controller = new AbortController();
  let timer;
  try {
    const promise = Promise.resolve().then(() => task(controller.signal));
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new AudienceMetricsFailure('report timeout'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
