import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const command = fileURLToPath(new URL('../scripts/redes/subir-imagenes.mjs', import.meta.url));
const preload = new URL('./fixtures/buffer-uploads.mjs', import.meta.url).href;
const organization = '6423fa34f02ed93a1a000001';
const secret = 'synthetic-buffer-upload-credential';
const firstId = '68a1f2c3d4e5f60718293a4b';
const secondId = '68a1f2c3d4e5f60718293a4c';

async function picture(folder, name, color, id) {
  const path = join(folder, name);
  const image = { width: 1080, height: 1350 };
  const bytes = await sharp({ create: { ...image, channels: 3, background: color } }).jpeg().toBuffer();
  writeFileSync(path, bytes);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const body = {
    id, type: 'image', mimeType: 'image/jpeg', status: 'ready',
    size: bytes.length, image, source: 'https://example.invalid/' + id,
  };
  return { path, digest, size: bytes.length, body };
}

async function batch(t) {
  const folder = mkdtempSync(join(tmpdir(), 'buffer-images-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // File name order deliberately differs from carousel order.
  const cover = await picture(folder, 'z portada.jpg', 'navy', firstId);
  const card = await picture(folder, 'a guía.jpg', 'orange', secondId);
  const trace = join(folder, 'requests.jsonl');
  const cancelTrace = join(folder, 'cancelled.txt');
  function upload({ second, key = secret, org = organization, timeout = 30_000 } = {}) {
    writeFileSync(trace, '');
    writeFileSync(cancelTrace, '');
    const result = spawnSync(process.execPath, ['--import', preload, command, cover.path, card.path], {
      encoding: 'utf8', timeout,
      env: {
        BUFFER_API_KEY: key, BUFFER_ORGANIZATION_ID: org, TEST_BUFFER_TRACE: trace,
        TEST_BUFFER_CANCEL_TRACE: cancelTrace,
        TEST_BUFFER_RESPONSES: JSON.stringify({
          [cover.digest]: { status: 201, body: cover.body },
          [card.digest]: second ?? { status: 201, body: card.body },
        }),
      },
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.doesNotMatch(result.stderr, /MODULE_NOT_FOUND|SyntaxError:/, result.stderr);
    assert.ok(!result.stdout.includes(secret) && !result.stderr.includes(secret), 'credential leaked');
    const requests = readFileSync(trace, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
    const cancellation = readFileSync(cancelTrace, 'utf8');
    return { ...result, requests, cancellation };
  }
  return { cover, card, upload };
}

function assertUpload(request, picture) {
  assert.equal(request.url, 'https://uploads.buffer.com/uploads');
  assert.equal(request.method, 'POST');
  assert.ok(request.authorized);
  assert.equal(request.digest, picture.digest);
  assert.equal(request.headers['tus-resumable'], '1.0.0');
  assert.equal(request.headers['upload-length'], String(picture.size));
  assert.equal(request.headers['content-type'], 'application/offset+octet-stream');
  const metadata = Object.fromEntries(request.headers['upload-metadata'].split(',').map((entry) => {
    const [key, value] = entry.trim().split(' ');
    return [key, Buffer.from(value, 'base64').toString()];
  }));
  assert.equal(metadata.organizationId, organization);
  assert.match(metadata.filename, /^[^/\\]+\.jpe?g$/i);
}

function assertStopped(result) {
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout.trim(), '', 'a failed batch must not supply a partial carousel');
  assert.ok(result.stderr.trim().length > 0, 'explain why the upload stopped');
}

test('local JPEGs reach the configured Buffer organization and yield ready image IDs in editorial order', async (t) => {
  const { cover, card, upload } = await batch(t);
  const result = upload();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.requests.length, 2);
  for (const file of [cover, card]) {
    assertUpload(result.requests.find((request) => request.digest === file.digest), file);
  }
  assert.deepEqual(JSON.parse(result.stdout), {
    organizationId: organization,
    assets: [{ image: { id: firstId } }, { image: { id: secondId } }],
  });
});

test('missing upload credentials or organization prevent any transfer', async (t) => {
  const { upload } = await batch(t);
  for (const options of [{ key: '' }, { org: '' }]) {
    const result = upload(options);
    assertStopped(result);
    assert.deepEqual(result.requests, []);
  }
});

test('a JPEG with readable headers but truncated pixels stops the batch before transfer', async (t) => {
  const { card, upload } = await batch(t);
  const bytes = readFileSync(card.path);
  const truncated = bytes.subarray(0, Math.floor(bytes.length / 2));
  assert.equal((await sharp(truncated).metadata()).format, 'jpeg');
  await assert.rejects(sharp(truncated).raw().toBuffer());
  writeFileSync(card.path, truncated);
  const result = upload();
  assertStopped(result);
  assert.deepEqual(result.requests, []);
});

test('a decodable JPEG over the X photo limit stops the batch before transfer', async (t) => {
  const { card, upload } = await batch(t);
  const bytes = readFileSync(card.path);
  // Legal JPEG comment segments add bytes without changing the pixel dimensions.
  const comment = Buffer.alloc(65537, 0x61);
  comment.set([0xff, 0xfe, 0xff, 0xff]);
  const oversized = Buffer.concat([bytes.subarray(0, 2), ...Array(81).fill(comment), bytes.subarray(2)]);
  assert.ok(oversized.length > 5 * 1024 * 1024 && oversized.length < 8_000_000);
  await sharp(oversized).raw().toBuffer();
  writeFileSync(card.path, oversized);
  const result = upload();
  assertStopped(result);
  assert.deepEqual(result.requests, []);
});

for (const [name, response] of [
  ['permission denied', () => ({ status: 403, body: { message: secret } })],
  ['stalled request', () => ({ stall: true })],
  ['interrupted response body after HTTP 201', () => ({ partialBody: true })],
  ['connection lost', () => ({ disconnect: true })],
  ['unready image', (body) => ({ status: 201, body: { ...body, status: 'processing' } })],
  ['wrong media type', (body) => ({ status: 201, body: { ...body, type: 'video', mimeType: 'video/mp4' } })],
  ['empty image ID', (body) => ({ status: 201, body: { ...body, id: '' } })],
  ['missing image ID', (body) => ({ status: 201, body: { ...body, id: undefined } })],
]) {
  test('no partial carousel after the cover succeeds and the next upload fails: ' + name, async (t) => {
    const { cover, card, upload } = await batch(t);
    const failed = upload({ second: response(card.body) });
    assertStopped(failed);
    assert.deepEqual(failed.requests.map((item) => item.digest), [cover.digest, card.digest]);
  });
}

test('a rejected streaming response is cancelled before the failed batch exits', async (t) => {
  const { cover, card, upload } = await batch(t);
  const failed = upload({ second: { streamingReject: true }, timeout: 3_000 });
  assertStopped(failed);
  assert.match(failed.cancellation, /^(?:signal-abort|body-cancel)\n$/);
  assert.deepEqual(failed.requests.map((item) => item.digest), [cover.digest, card.digest]);
});

test('a fetch rejection from redirect handling is cancelled before the failed batch exits', async (t) => {
  const { cover, card, upload } = await batch(t);
  const failed = upload({ second: { redirectReject: true }, timeout: 3_000 });
  assertStopped(failed);
  assert.equal(failed.cancellation, 'redirect-signal-abort\n');
  assert.deepEqual(failed.requests.map((item) => item.digest), [cover.digest, card.digest]);
});
