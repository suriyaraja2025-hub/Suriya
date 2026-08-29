// Watch Log — photo intake.
//
// Photos are picked from the phone's gallery (a plain file input, never a
// forced camera capture) because the supervisor shoots them in a separate
// timestamp-camera app first.
//
// Compression rules, in priority order:
//   1. If the file is already small, store the ORIGINAL bytes untouched.
//      Nothing is re-encoded, so a burned-in timestamp and the EXIF data
//      survive exactly as the camera app wrote them.
//   2. Otherwise downscale only if the long edge exceeds the limit (default
//      1600px, which keeps a burned-in timestamp strip readable) and re-encode
//      as JPEG. Never upscale.
//   3. If the re-encode somehow comes out bigger, or the browser cannot decode
//      the format at all (HEIC on some devices), fall back to the original
//      bytes. Storing a big file beats losing evidence.

import { newId } from './model.js';

async function decode(file) {
  if (globalThis.createImageBitmap) {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch { /* fall through to <img> */ }
  }
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not decode image'));
      img.src = url;
    });
  } finally {
    // Revoked after the image has loaded; the decoded bitmap keeps its pixels.
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
}

function toBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    if (canvas.toBlob) {
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Encode failed'))), type, quality);
    } else {
      reject(new Error('Canvas encoding is not supported by this browser'));
    }
  });
}

/**
 * Turn a picked File into a stored photo record.
 * Returns { id, blob, mime, width, height, bytes, at, name, original }.
 */
export async function ingest(file, settings) {
  const maxDim = Number(settings?.photoMaxDim) || 1600;
  const quality = Number(settings?.photoQuality) || 0.72;
  const keepUnder = (Number(settings?.photoKeepOriginalUnderKB) || 300) * 1024;
  const at = new Date().toISOString();

  const base = {
    id: newId(),
    at,
    name: file.name || 'photo',
    mime: file.type || 'application/octet-stream',
  };

  // 1. Small enough already — keep the exact bytes the camera app produced.
  if (file.size <= keepUnder) {
    let dims = { width: null, height: null };
    try {
      const bmp = await decode(file);
      dims = { width: bmp.width, height: bmp.height };
      bmp.close?.();
    } catch { /* dimensions are cosmetic */ }
    return { ...base, blob: file, bytes: file.size, original: true, ...dims };
  }

  // 2. Downscale + re-encode.
  try {
    const bmp = await decode(file);
    const w0 = bmp.width, h0 = bmp.height;
    if (!w0 || !h0) throw new Error('Zero-sized image');

    const scale = Math.min(1, maxDim / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // White matte so a transparent PNG does not turn black as a JPEG.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();

    const out = await toBlob(canvas, 'image/jpeg', quality);
    canvas.width = canvas.height = 0;

    if (out.size >= file.size) {
      return { ...base, blob: file, bytes: file.size, width: w0, height: h0, original: true };
    }
    return {
      ...base,
      mime: 'image/jpeg',
      blob: out,
      bytes: out.size,
      width: w,
      height: h,
      original: false,
      sourceBytes: file.size,
    };
  } catch {
    // 3. Undecodable format — never drop the file.
    return { ...base, blob: file, bytes: file.size, original: true, undecodable: true };
  }
}

export function humanBytes(n) {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
