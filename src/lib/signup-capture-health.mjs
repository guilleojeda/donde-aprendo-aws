import { CloudWatchClient, GetMetricStatisticsCommand } from '@aws-sdk/client-cloudwatch';

const FUNCTION_NAME = 'donde-aprendo-aws-password-reset';
const METRICS = ['Errors', 'Throttles'];
const PERIOD_SECONDS = 86_400;
const DAY_MS = PERIOD_SECONDS * 1_000;
const RETENTION_DAYS = 455;
const RETENTION_BUFFER_DAYS = 1;
const METRIC_DELAY_MS = 15 * 60 * 1_000;
const READ_TIMEOUT_MS = 5_000;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const UTC_INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u;

function unavailable() {
  const error = new Error('signup capture health unavailable');
  error.name = 'SignupCaptureHealthUnavailable';
  return error;
}

function iso(timestamp) {
  return new Date(timestamp).toISOString();
}

function dayStart(timestamp) {
  return Math.floor(timestamp / DAY_MS) * DAY_MS;
}

function parseDay(value, name) {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) throw new TypeError(`${name} must be a UTC date`);
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp) || iso(timestamp).slice(0, 10) !== value) {
    throw new TypeError(`${name} must be a valid UTC date`);
  }
  return timestamp;
}

function parseAsOf(value, now) {
  const source = value ?? now();
  const timestamp = source instanceof Date
    ? source.getTime()
    : typeof source === 'number'
      ? source
      : typeof source === 'string' && UTC_INSTANT_PATTERN.test(source)
        ? Date.parse(source)
        : NaN;
  if (!Number.isFinite(timestamp) || timestamp < 0) throw new TypeError('asOf must be a valid UTC instant');
  return timestamp;
}

function metricCommand(metricName, startTime, endTime) {
  return new GetMetricStatisticsCommand({
    Namespace: 'AWS/Lambda',
    MetricName: metricName,
    Dimensions: [{ Name: 'FunctionName', Value: FUNCTION_NAME }],
    StartTime: new Date(startTime),
    EndTime: new Date(endTime),
    Period: PERIOD_SECONDS,
    Statistics: ['Sum'],
  });
}

function datapointTimestamp(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return Date.parse(value);
  return NaN;
}

function readAffectedDays(response, queryStart, queryEnd, maxDatapoints) {
  if (!response || typeof response !== 'object' || !Array.isArray(response.Datapoints)
    || Object.hasOwn(response, 'NextToken') || Object.hasOwn(response, 'IsTruncated')
    || response.Datapoints.length > maxDatapoints) throw unavailable();
  const seenDays = new Set();
  const affectedDays = new Set();
  for (const point of response.Datapoints) {
    const timestamp = datapointTimestamp(point?.Timestamp);
    if (!Number.isFinite(timestamp) || timestamp < queryStart || timestamp > queryEnd
      || typeof point?.Sum !== 'number' || !Number.isFinite(point.Sum) || point.Sum < 0) {
      throw unavailable();
    }
    const pointDay = dayStart(timestamp);
    if (seenDays.has(pointDay)) throw unavailable();
    seenDays.add(pointDay);
    if (point.Sum > 0) affectedDays.add(pointDay);
  }
  return affectedDays;
}

function mergeGaps(gaps) {
  const sorted = gaps.filter(([start, end]) => end > start).sort(([left], [right]) => left - right);
  const merged = [];
  for (const [start, end] of sorted) {
    const previous = merged.at(-1);
    if (previous && start <= previous[1]) previous[1] = Math.max(previous[1], end);
    else merged.push([start, end]);
  }
  return merged.map(([start, end]) => ({ start: iso(start), end: iso(end) }));
}

export function createSignupHealthReader({ client, region = process.env.AWS_REGION ?? 'us-east-1', now = Date.now } = {}) {
  const cloudWatch = client ?? new CloudWatchClient({ region });
  if (!cloudWatch || typeof cloudWatch.send !== 'function') throw new TypeError('client must implement send');
  if (typeof now !== 'function') throw new TypeError('now must be a function');

  return {
    async read({ start, end, asOf, signal } = {}) {
      const requestedStart = parseDay(start, 'start');
      const requestedEnd = parseDay(end, 'end');
      if (requestedEnd <= requestedStart) throw new TypeError('range must be increasing');
      const asOfTimestamp = parseAsOf(asOf, now);
      const availableFromTimestamp = dayStart(asOfTimestamp
        - (RETENTION_DAYS - RETENTION_BUFFER_DAYS) * DAY_MS);
      const checkedThroughTimestamp = asOfTimestamp - METRIC_DELAY_MS;
      const result = {
        gaps: [],
        availableFrom: iso(availableFromTimestamp).slice(0, 10),
        checkedThrough: iso(Math.max(0, checkedThroughTimestamp)),
      };

      const queryStart = Math.max(availableFromTimestamp, requestedStart - DAY_MS);
      const queryEnd = Math.min(checkedThroughTimestamp, requestedEnd + DAY_MS);
      if (queryEnd <= queryStart) return result;
      if (signal?.aborted) throw unavailable();

      const providerSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(READ_TIMEOUT_MS)])
        : AbortSignal.timeout(READ_TIMEOUT_MS);
      const maxDatapoints = Math.ceil((queryEnd - queryStart) / DAY_MS) + 1;
      let responses;
      try {
        responses = await Promise.all(METRICS.map(async (metricName) => {
          const response = await cloudWatch.send(
            metricCommand(metricName, queryStart, queryEnd),
            { abortSignal: providerSignal },
          );
          return readAffectedDays(response, queryStart, queryEnd, maxDatapoints);
        }));
      } catch (error) {
        if (error?.name === 'SignupCaptureHealthUnavailable') throw error;
        throw unavailable();
      }

      const gaps = [];
      for (const timestamp of responses.flatMap((days) => [...days])) {
        // A failed or throttled invocation can be retried across UTC midnight.
        gaps.push([
          Math.max(requestedStart, timestamp - DAY_MS),
          Math.min(requestedEnd, timestamp + 2 * DAY_MS),
        ]);
      }
      result.gaps = mergeGaps(gaps);
      return result;
    },
  };
}
