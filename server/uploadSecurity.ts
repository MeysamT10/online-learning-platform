import fs from 'fs';
import path from 'path';

export type DetectedImageType = 'jpeg' | 'png' | 'webp';

const MIME_BY_TYPE: Record<DetectedImageType, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const EXTS_BY_TYPE: Record<DetectedImageType, string[]> = {
  jpeg: ['.jpg', '.jpeg'],
  png: ['.png'],
  webp: ['.webp'],
};

export function safeUnlink(filePath: string | undefined): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Ignore cleanup failures
  }
}

export function detectImageTypeFromBuffer(header: Buffer): DetectedImageType | null {
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return 'jpeg';
  }
  if (
    header.length >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  ) {
    return 'png';
  }
  if (
    header.length >= 12 &&
    header.subarray(0, 4).toString('ascii') === 'RIFF' &&
    header.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

export function detectImageTypeFromFile(filePath: string): DetectedImageType | null {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(16);
    try {
      const read = fs.readSync(fd, buf, 0, 16, 0);
      return detectImageTypeFromBuffer(buf.subarray(0, read));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

export function validateUploadedImageFile(params: {
  filePath: string;
  originalName: string;
  claimedMime: string;
}): { ok: true; detectedType: DetectedImageType; mimeType: string } | { ok: false; error: string } {
  const detected = detectImageTypeFromFile(params.filePath);
  if (!detected) {
    safeUnlink(params.filePath);
    return {
      ok: false,
      error: 'محتوای واقعی فایل تصویر معتبر نیست (فقط JPG، PNG و WebP مجاز هستند).',
    };
  }

  const ext = path.extname(params.originalName || '').toLowerCase();
  const allowedClaimedMimes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
  const claimed = String(params.claimedMime || '').toLowerCase();

  if (claimed && !allowedClaimedMimes.includes(claimed)) {
    safeUnlink(params.filePath);
    return { ok: false, error: 'نوع MIME فایل تصویر غیرمجاز است.' };
  }

  const expectedMime = MIME_BY_TYPE[detected];
  const normalizedClaimed = claimed === 'image/jpg' ? 'image/jpeg' : claimed;
  if (normalizedClaimed && normalizedClaimed !== expectedMime) {
    safeUnlink(params.filePath);
    return { ok: false, error: 'نوع MIME اعلام‌شده با محتوای واقعی تصویر مطابقت ندارد.' };
  }

  if (ext && !EXTS_BY_TYPE[detected].includes(ext)) {
    safeUnlink(params.filePath);
    return { ok: false, error: 'پسوند فایل با محتوای واقعی تصویر مطابقت ندارد.' };
  }

  return { ok: true, detectedType: detected, mimeType: expectedMime };
}
