import { createHash } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';

const STORAGE_ERROR_MESSAGE = 'signup history storage unavailable';

function hash(value) {
  return createHash('sha256').update(value).digest('base64url');
}

function validateIdentity(identity) {
  if (!identity || typeof identity.issuer !== 'string' || identity.issuer.length === 0
    || typeof identity.sub !== 'string' || identity.sub.length === 0) {
    throw new TypeError('identity requires an issuer and subject');
  }
}

function validateTimestamp(verifiedAt) {
  if (!Number.isSafeInteger(verifiedAt) || verifiedAt < 0) {
    throw new TypeError('verifiedAt must be a finite timestamp');
  }
  const date = new Date(verifiedAt);
  if (Number.isNaN(date.getTime())) throw new TypeError('verifiedAt must be a finite timestamp');
  return verifiedAt;
}

function validCalendarDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(day)) return false;
  const date = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

function dayFromTimestamp(verifiedAt) {
  return new Date(validateTimestamp(verifiedAt)).toISOString().slice(0, 10);
}

export function signupMarkerKey(identity) {
  validateIdentity(identity);
  return `SIGNUP#${hash(JSON.stringify([identity.issuer, identity.sub]))}`;
}

export function signupDayKey(dayOrTimestamp) {
  if (typeof dayOrTimestamp === 'string') {
    if (!validCalendarDay(dayOrTimestamp)) throw new TypeError('day must be a valid UTC calendar date');
    return `SIGNUP_DAY#${dayOrTimestamp}`;
  }
  if (dayOrTimestamp instanceof Date) return `SIGNUP_DAY#${dayFromTimestamp(dayOrTimestamp.getTime())}`;
  return `SIGNUP_DAY#${dayFromTimestamp(dayOrTimestamp)}`;
}

export function createSignupHistoryStore({ tableName, region, client } = {}) {
  if (typeof tableName !== 'string' || tableName.trim() === '') throw new TypeError('tableName is required');
  const documentClient = client ?? DynamoDBDocumentClient.from(
    new DynamoDBClient({ region: region ?? process.env.AWS_REGION ?? 'us-east-1' }),
    { marshallOptions: { removeUndefinedValues: true } },
  );
  if (!documentClient || typeof documentClient.send !== 'function') throw new TypeError('client must implement send');

  return {
    async recordVerification(identity, verifiedAt) {
      const markerKey = signupMarkerKey(identity);
      const dayKey = signupDayKey(verifiedAt);
      try {
        await documentClient.send(new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: tableName,
                Item: { pk: markerKey, verifiedAt },
                ConditionExpression: 'attribute_not_exists(pk)',
              },
            },
            {
              Update: {
                TableName: tableName,
                Key: { pk: dayKey },
                UpdateExpression: 'SET #signupCount = if_not_exists(#signupCount, :zero) + :one',
                ExpressionAttributeNames: { '#signupCount': 'signupCount' },
                ExpressionAttributeValues: { ':zero': 0, ':one': 1 },
              },
            },
          ],
        }));
        return true;
      } catch {
        // A lost acknowledgement and a duplicate both leave a committed marker.
        // Only this transaction creates markers, so finding one proves the increment.
        const result = await documentClient.send(new GetCommand({
          TableName: tableName,
          Key: { pk: markerKey },
          ConsistentRead: true,
          ProjectionExpression: 'verifiedAt',
        })).catch(() => null);
        const existingAt = result?.Item?.verifiedAt;
        if (Number.isSafeInteger(existingAt) && existingAt >= 0) return false;
        throw new Error(STORAGE_ERROR_MESSAGE);
      }
    },
  };
}
