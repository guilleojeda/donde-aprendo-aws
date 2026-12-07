import type { APIRoute } from 'astro';
import { getAccountAuth } from '../../../lib/account-runtime.mjs';

export const prerender = false;

export const ALL: APIRoute = async ({ request }) => {
  try {
    const auth = await getAccountAuth();
    return await auth.handle(request);
  } catch {
    return new Response(JSON.stringify({ eligible: false }), {
      status: request.method === 'POST' ? 200 : 405,
      headers: {
        'cache-control': 'private, no-store',
        'content-type': 'application/json; charset=utf-8',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        ...(request.method === 'POST' ? {} : { allow: 'POST' }),
      },
    });
  }
};
