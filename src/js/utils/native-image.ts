import {
  NativeEngineClient,
  shouldUseNativeEngine,
  type NativeEngineSession,
} from './native-engine-client.js';

export type NativeImageFormat = 'jpeg' | 'webp' | 'png';

export interface NativeImageResizeRequest {
  operation:
    | 'image.resize-jpeg'
    | 'image.resize-webp'
    | 'image.deskew-jpeg'
    | 'image.deskew-webp'
    | 'image.deskew-png';
  options: {
    maxEdge: number;
    quality: number;
    threshold?: number;
  };
}

export interface NativeImageResizeResult {
  blob: Blob;
  filename: string;
}

const SUPPORTED_INPUT_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);
const SUPPORTED_INPUT_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

export function createNativeImageResizeRequest({
  file,
  format,
  maxEdge,
  quality,
  deskew,
  targetBytes,
  session,
}: {
  file: Pick<File, 'name' | 'size' | 'type'>;
  format: string;
  maxEdge: number;
  quality: number;
  deskew: boolean;
  targetBytes: number;
  session: NativeEngineSession | null;
}): NativeImageResizeRequest | null {
  const extension = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  if (
    !session ||
    !shouldUseNativeEngine(file, session) ||
    targetBytes > 0 ||
    !Number.isSafeInteger(maxEdge) ||
    maxEdge > 20_000 ||
    maxEdge < (deskew ? 1000 : 32) ||
    !Number.isSafeInteger(quality) ||
    quality < 10 ||
    quality > 100 ||
    (!deskew && format !== 'jpeg' && format !== 'webp') ||
    !['jpeg', 'webp', 'png'].includes(format) ||
    (!SUPPORTED_INPUT_EXTENSIONS.has(extension) &&
      !SUPPORTED_INPUT_TYPES.has(file.type))
  ) {
    return null;
  }

  const normalizedFormat = format as NativeImageFormat;
  return {
    operation: deskew
      ? (`image.deskew-${normalizedFormat}` as NativeImageResizeRequest['operation'])
      : normalizedFormat === 'jpeg'
        ? 'image.resize-jpeg'
        : 'image.resize-webp',
    options: {
      maxEdge,
      quality,
      ...(deskew ? { threshold: 0.5 } : {}),
    },
  };
}

export async function resizeNativeImage(
  session: NativeEngineSession,
  file: File,
  request: NativeImageResizeRequest
): Promise<NativeImageResizeResult> {
  const result = await new NativeEngineClient(session).processFiles(
    request.operation,
    [file],
    { options: request.options }
  );
  if (result.type !== 'file') {
    throw new Error('Native image task did not return a file.');
  }
  return {
    blob: result.blob,
    filename: result.filename,
  };
}
