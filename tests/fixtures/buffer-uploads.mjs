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
  if (result.redirectReject) {
    let stopped = false;
    const timer = setTimeout(() => {}, 60000);
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      appendFileSync(process.env.TEST_BUFFER_CANCEL_TRACE, 'redirect-signal-abort\n');
    };
    request.signal.addEventListener('abort', stop, { once: true });
    throw new TypeError('redirect rejected');
  }
  // Simulate a connection that outlives the parent guard unless the command
  // aborts it, either before headers or partway through the response body.
  const waitForAbort = () => delay(60000, undefined, { signal: request.signal });
  if (result.stall) await waitForAbort();
  if (result.streamingReject) {
    let timer;
    let stopped = false;
    let cancellationRecorded = false;
    const recordCancellation = (kind) => {
      if (cancellationRecorded) return;
      cancellationRecorded = true;
      appendFileSync(process.env.TEST_BUFFER_CANCEL_TRACE, kind + '\n');
    };
    const stop = (kind, controller) => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      recordCancellation(kind);
      if (controller) controller.close();
    };
    const stream = new ReadableStream({
      start(controller) {
        timer = setTimeout(() => {}, 60000);
        const onAbort = () => stop('signal-abort', controller);
        request.signal.addEventListener('abort', onAbort, { once: true });
        if (request.signal.aborted) onAbort();
      },
      cancel() {
        stop('body-cancel');
      },
    });
    return new Response(stream, { status: 403, headers: { 'Content-Type': 'application/json' } });
  }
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
