import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import sharp from 'sharp';

const UPLOAD_URL = 'https://uploads.buffer.com/uploads';
const MAX_IMAGES = 20;
const MAX_IMAGE_BYTES = 5_000_000;
const REQUEST_TIMEOUT_MS = 15_000;
const ASSET_ID = /^[a-f\d]{24}$/i;

class UploadFailure extends Error {}

function requireConfiguration() {
  const apiKey = process.env.BUFFER_API_KEY;
  const organizationId = process.env.BUFFER_ORGANIZATION_ID;

  if (typeof apiKey !== 'string' || apiKey.length === 0 || !apiKey.trim()) {
    throw new UploadFailure('BUFFER_API_KEY is required.');
  }
  if (typeof organizationId !== 'string' || organizationId.length === 0 || !organizationId.trim()) {
    throw new UploadFailure('BUFFER_ORGANIZATION_ID is required.');
  }
  if (/\r|\n/.test(apiKey) || /\r|\n/.test(organizationId)) {
    throw new UploadFailure('Buffer configuration contains an invalid control character.');
  }

  return { apiKey, organizationId };
}

async function readAndValidateImage(filePath, index) {
  const fileName = basename(filePath);
  if (!fileName || !/^.+\.(?:jpe?g)$/i.test(fileName)) {
    throw new UploadFailure(`image ${index} must have a .jpg or .jpeg filename.`);
  }

  let bytes;
  try {
    bytes = await readFile(filePath);
  } catch {
    throw new UploadFailure(`unable to read image ${index}.`);
  }

  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new UploadFailure(`image ${index} exceeds the ${MAX_IMAGE_BYTES}-byte limit.`);
  }

  try {
    const metadata = await sharp(bytes).metadata();
    if (metadata.format !== 'jpeg') {
      throw new Error('not a JPEG');
    }

    // A metadata read can succeed for a truncated JPEG. Decode all pixels so
    // every file is known to be usable before the first transfer starts.
    await sharp(bytes).raw().toBuffer();
  } catch {
    throw new UploadFailure(`image ${index} is not a decodable JPEG.`);
  }

  return { bytes, fileName };
}

function uploadMetadata(fileName, organizationId) {
  const encode = (value) => Buffer.from(value).toString('base64');
  return `filename ${encode(fileName)},organizationId ${encode(organizationId)}`;
}

async function uploadImage({ apiKey, organizationId }, image, index) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    let response;
    try {
      response = await fetch(UPLOAD_URL, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Tus-Resumable': '1.0.0',
          'Content-Type': 'application/offset+octet-stream',
          'Upload-Length': String(image.bytes.length),
          'Upload-Metadata': uploadMetadata(image.fileName, organizationId),
        },
        body: image.bytes,
      });
    } catch {
      throw new UploadFailure(`upload ${index} did not complete.`);
    }

    if (response.status !== 201) {
      // A rejected response may still have a streaming body. Abort the same
      // request signal before returning so the body cannot keep the process
      // alive after this batch has failed.
      controller.abort();
      throw new UploadFailure(`upload ${index} was rejected by Buffer.`);
    }

    let body;
    try {
      // Keep the timeout active through the complete response body, not only
      // until HTTP headers arrive.
      body = JSON.parse(await response.text());
    } catch {
      throw new UploadFailure(`upload ${index} returned an incomplete response.`);
    }

    if (
      body === null ||
      typeof body !== 'object' ||
      body.type !== 'image' ||
      body.mimeType !== 'image/jpeg' ||
      body.status !== 'ready' ||
      typeof body.id !== 'string' ||
      !ASSET_ID.test(body.id)
    ) {
      throw new UploadFailure(`upload ${index} did not return a ready JPEG asset.`);
    }

    return { image: { id: body.id } };
  } finally {
    clearTimeout(timeout);
  }
}

async function main() {
  const paths = process.argv.slice(2);
  if (paths.length < 1 || paths.length > MAX_IMAGES) {
    throw new UploadFailure(`expected between 1 and ${MAX_IMAGES} JPEG paths.`);
  }

  const configuration = requireConfiguration();
  const images = [];
  for (const [offset, filePath] of paths.entries()) {
    images.push(await readAndValidateImage(filePath, offset + 1));
  }

  const assets = [];
  for (const [offset, image] of images.entries()) {
    assets.push(await uploadImage(configuration, image, offset + 1));
  }

  process.stdout.write(`${JSON.stringify({ organizationId: configuration.organizationId, assets })}\n`);
}

try {
  await main();
} catch (error) {
  const message = error instanceof UploadFailure ? error.message : 'unexpected upload failure.';
  console.error(`Buffer image upload failed: ${message}`);
  process.exitCode = 1;
}
