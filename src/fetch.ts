import type { Fetchable } from 'astro';
import { astro, FetchState } from 'astro/fetch';
import { isPrivatePath } from './lib/amplify-security.mjs';
import { audienceMethodNotAllowed, withPrivateResponsePolicy } from './lib/private-response.mjs';

export default {
  async fetch(request) {
    const state = new FetchState(request);
    // Astro checks form origins and normalizes HEAD before endpoint dispatch.
    if ((state.pathname === '/api/internal/audience-metrics/' || state.pathname === '/api/internal/audience-metrics')
      && request.method !== 'GET') return audienceMethodNotAllowed();
    const response = await astro(state);

    if (isPrivatePath(state.pathname)) return withPrivateResponsePolicy(response);
    if (state.pathname === '/c' || state.pathname.startsWith('/c/')) {
      response.headers.set('Cache-Control', 'no-store');
    }

    return response;
  },
} satisfies Fetchable;
