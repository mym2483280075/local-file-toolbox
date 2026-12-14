import {
  NativeEngineClient,
  readNativeEngineSession,
} from './native-engine-client.js';
import {
  createNativeImageResizeRequest,
  resizeNativeImage,
  type NativeImageFormat,
} from './native-image.js';

const session = readNativeEngineSession();
const readyPromise = session
  ? new NativeEngineClient(session)
      .getCapabilities()
      .then((capabilities) => {
        const operations = new Set(
          capabilities.operations.map((operation) => operation.id)
        );
        return [
          'image.deskew-jpeg',
          'image.deskew-webp',
          'image.deskew-png',
        ].every((operation) => operations.has(operation));
      })
      .catch(() => false)
  : Promise.resolve(false);

const bridge: NativeImageBridge = {
  available: false,
  ready: () => readyPromise,
  async resize(
    file: File,
    {
      format,
      maxEdge,
      quality,
      deskew,
      targetBytes,
    }: {
      format: NativeImageFormat;
      maxEdge: number;
      quality: number;
      deskew: boolean;
      targetBytes: number;
    }
  ) {
    const request = createNativeImageResizeRequest({
      file,
      format,
      maxEdge,
      quality,
      deskew,
      targetBytes,
      session,
    });
    if (!session || !request) return null;
    try {
      return await resizeNativeImage(session, file, request);
    } catch (error) {
      console.warn('Native image resize failed; falling back:', error);
      return null;
    }
  },
};

window.__LFT_NATIVE_IMAGE__ = bridge;
void readyPromise.then((available) => {
  bridge.available = available;
  window.dispatchEvent(
    new CustomEvent('lft-native-image-ready', { detail: { available } })
  );
});

export interface NativeImageBridge {
  available: boolean;
  ready(): Promise<boolean>;
  resize(
    file: File,
    options: {
      format: NativeImageFormat;
      maxEdge: number;
      quality: number;
      deskew: boolean;
      targetBytes: number;
    }
  ): Promise<{ blob: Blob; filename: string } | null>;
}
