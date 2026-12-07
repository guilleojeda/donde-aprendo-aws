import type { APIRoute } from 'astro';
import { createAudienceMetricsHandler } from '../../../../lib/audience-metrics.mjs';

export const prerender = false;

let handler: ReturnType<typeof createAudienceMetricsHandler> | undefined;

function getHandler() {
  return handler ??= createAudienceMetricsHandler();
}

export const ALL: APIRoute = ({ request }) => getHandler()(request);
