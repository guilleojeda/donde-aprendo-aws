import { createAccountStore } from '../lib/account-store.mjs';
import { createSignupHistoryStore } from '../lib/signup-history.mjs';

const RESET_TRIGGER = 'PostConfirmation_ConfirmForgotPassword';
const SIGNUP_TRIGGER = 'PostConfirmation_ConfirmSignUp';

function identityForEvent(event, expectedIssuer) {
  const { region, userPoolId } = event;
  const sub = event.request?.userAttributes?.sub;
  if (typeof region !== 'string' || !/^[a-z0-9-]+$/.test(region)
    || typeof userPoolId !== 'string' || !userPoolId.startsWith(`${region}_`)
    || typeof sub !== 'string' || sub.length === 0) {
    throw new TypeError('invalid Cognito post-confirmation event');
  }
  const issuer = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;
  if (expectedIssuer && issuer !== expectedIssuer) throw new TypeError('invalid Cognito post-confirmation issuer');
  return { issuer, sub };
}

export function createPasswordResetHandler({ store, signupHistory, now = Date.now, issuer } = {}) {
  if (!store || typeof store.advanceAuthBoundary !== 'function') {
    throw new TypeError('store does not implement advanceAuthBoundary');
  }
  if (signupHistory !== undefined && typeof signupHistory?.recordVerification !== 'function') {
    throw new TypeError('signupHistory does not implement recordVerification');
  }
  if (typeof now !== 'function') throw new TypeError('now must be a function');
  return async function handlePasswordReset(event) {
    const signup = event?.triggerSource === SIGNUP_TRIGGER;
    if (!signup && event?.triggerSource !== RESET_TRIGGER) return event;
    if (signup && ![true, 'true'].includes(event.request?.userAttributes?.email_verified)) return event;

    const identity = identityForEvent(event, issuer);
    const atMs = now();
    if (!Number.isFinite(atMs) || atMs < 0) throw new TypeError('clock returned an invalid time');
    if (signup) {
      try {
        await signupHistory.recordVerification(identity, Math.floor(atMs));
      } catch {
        throw new Error('signup history storage unavailable');
      }
    } else {
      await store.advanceAuthBoundary(identity, Math.floor(atMs));
    }
    return event;
  };
}

let lambdaHandler;

export async function handler(event) {
  if (!lambdaHandler) {
    const tableName = process.env.ACCOUNTS_TABLE;
    const store = createAccountStore({ tableName, region: process.env.AWS_REGION || 'us-east-1' });
    const signupHistory = createSignupHistoryStore({ tableName, region: process.env.AWS_REGION || 'us-east-1' });
    lambdaHandler = createPasswordResetHandler({ store, signupHistory, issuer: process.env.COGNITO_ISSUER });
  }
  return lambdaHandler(event);
}
