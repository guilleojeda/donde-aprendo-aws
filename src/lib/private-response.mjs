export function audienceMethodNotAllowed() {
  return Response.json({ error: 'METHOD_NOT_ALLOWED' }, {
    status: 405,
    headers: { Allow: 'GET', 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' },
  });
}

/** @param {Response} response */
export function withPrivateResponsePolicy(response) {
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
