// Loaded only in the command's child process. Record actual requests, including
// incomplete batches, without sending test images or credentials to a provider.
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const responses = JSON.parse(process.env.TEST_BUFFER_RESPONSES);
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const bytes = Buffer.from(await request.arrayBuffer());
  const digest = createHash('sha256').update(bytes).digest('hex');
  const headers = Object.fromEntries(request.headers);
  const authorized = headers.authorization === 'Bearer ' + process.env.BUFFER_API_KEY;
  delete headers.authorization;
  appendFileSync(process.env.TEST_BUFFER_TRACE, JSON.stringify({
    url: request.url, method: request.method, headers, authorized, digest,
  }) + '\n');
  const result = responses[digest];
  if (!result) throw new Error('Unexpected file content');
  // Simulate a connection that outlives the parent guard unless the command
  // aborts it, either before headers or partway through the response body.
  const waitForAbort = () => delay(60000, undefined, { signal: request.signal });
  if (result.stall) await waitForAbort();
  if (result.partialBody) {
    const stream = new ReadableStream({
      async start(controller) {
        controller.enqueue(Buffer.from('{"id":"'));
        await waitForAbort();
      },
    });
    return new Response(stream, { status: 201, headers: { 'Content-Type': 'application/json' } });
  }
  if (result.disconnect) throw new TypeError('Connection lost');
  return Response.json(result.body, { status: result.status });
};
