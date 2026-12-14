import { describe, expect, it } from 'vitest';
import {
  NATIVE_LARGE_FILE_THRESHOLD_BYTES,
  type NativeEngineSession,
} from '../js/utils/native-engine-client';
import { createNativeImageResizeRequest } from '../js/utils/native-image';

const SESSION: NativeEngineSession = {
  baseUrl: 'http://127.0.0.1:54321',
  token: 'a'.repeat(43),
};

function request(overrides: Record<string, unknown> = {}) {
  return createNativeImageResizeRequest({
    file: {
      name: 'photo.jpg',
      size: NATIVE_LARGE_FILE_THRESHOLD_BYTES,
      type: 'image/jpeg',
    },
    format: 'jpeg',
    maxEdge: 1920,
    quality: 80,
    deskew: false,
    targetBytes: 0,
    session: SESSION,
    ...overrides,
  });
}

describe('native image resize selection', () => {
  it('selects JPEG for a large supported image without a target size', () => {
    expect(request()).toEqual({
      operation: 'image.resize-jpeg',
      options: { maxEdge: 1920, quality: 80 },
    });
  });

  it('selects WebP for a large PNG input', () => {
    expect(
      request({
        file: {
          name: 'scan.png',
          size: NATIVE_LARGE_FILE_THRESHOLD_BYTES,
          type: 'image/png',
        },
        format: 'webp',
        quality: 70,
      })
    ).toEqual({
      operation: 'image.resize-webp',
      options: { maxEdge: 1920, quality: 70 },
    });
  });

  it.each([
    ['jpeg', 'image.deskew-jpeg'],
    ['webp', 'image.deskew-webp'],
    ['png', 'image.deskew-png'],
  ])('selects OpenCV deskew for %s output', (format, operation) => {
    expect(
      request({
        format,
        deskew: true,
        quality: 65,
      })
    ).toEqual({
      operation,
      options: { maxEdge: 1920, quality: 65, threshold: 0.5 },
    });
  });

  it.each([
    { file: { name: 'small.jpg', size: 1024, type: 'image/jpeg' } },
    { targetBytes: 1 },
    { maxEdge: 0 },
    { maxEdge: 999, deskew: true },
    { quality: 9 },
    { format: 'png' },
    {
      file: {
        name: 'image.gif',
        size: NATIVE_LARGE_FILE_THRESHOLD_BYTES,
        type: 'image/gif',
      },
    },
    { session: null },
  ])('keeps browser processing when options are unsupported: %o', (options) => {
    expect(request(options)).toBeNull();
  });
});
