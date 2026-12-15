import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NATIVE_LARGE_FILE_THRESHOLD_BYTES,
  NativeEngineClient,
  clearNativeEngineSession,
  readNativeEngineSession,
  shouldUseNativeEngine,
  shouldUseNativeEngineForFiles,
  validateNativeEngineSession,
} from '@/js/utils/native-engine-client';

const SESSION = {
  baseUrl: 'http://127.0.0.1:43210',
  token: 'a'.repeat(43),
};

afterEach(() => {
  delete window.__LOCAL_FILE_TOOLBOX_ENGINE__;
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('native engine session', () => {
  it('accepts only an authenticated loopback origin', () => {
    expect(validateNativeEngineSession(SESSION)).toEqual(SESSION);
    expect(
      validateNativeEngineSession({
        ...SESSION,
        baseUrl: 'https://example.com',
      })
    ).toBeNull();
    expect(
      validateNativeEngineSession({
        ...SESSION,
        baseUrl: 'http://localhost:43210',
      })
    ).toBeNull();
    expect(
      validateNativeEngineSession({ ...SESSION, token: 'short' })
    ).toBeNull();
  });

  it('reads an injected desktop-shell session', () => {
    window.__LOCAL_FILE_TOOLBOX_ENGINE__ = SESSION;
    expect(readNativeEngineSession()).toEqual(SESSION);
  });

  it('inherits the injected session inside a same-origin desktop iframe', () => {
    const parentWindow: Record<string, unknown> = {
      __LOCAL_FILE_TOOLBOX_ENGINE__: SESSION,
      sessionStorage: window.sessionStorage,
      location: window.location,
      history: window.history,
    };
    parentWindow.parent = parentWindow as unknown as Window;
    const frameWindow = {
      parent: parentWindow,
      sessionStorage: window.sessionStorage,
      location: {
        hash: '',
        href: 'http://127.0.0.1:43210/image-compress.html',
      },
      history: window.history,
    } as unknown as Window;
    expect(readNativeEngineSession(frameWindow)).toEqual(SESSION);
  });

  it('ignores a non-configurable injected property when clearing a session', () => {
    const scope = {
      sessionStorage: { removeItem: vi.fn() },
    } as unknown as Window;
    Object.defineProperty(scope, '__LOCAL_FILE_TOOLBOX_ENGINE__', {
      configurable: false,
      value: SESSION,
    });
    expect(() => clearNativeEngineSession(scope)).not.toThrow();
  });

  it('consumes a native session from the fragment and preserves other hash data', () => {
    const encoded = btoa(JSON.stringify(SESSION))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    window.history.replaceState(
      null,
      '',
      `/repair-pdf.html#keep=1&native-engine=${encoded}`
    );

    expect(readNativeEngineSession()).toEqual(SESSION);
    expect(window.location.hash).toBe('#keep=1');
    expect(
      sessionStorage.getItem('local-file-toolbox-native-engine')
    ).toContain(SESSION.baseUrl);
  });

  it('uses native only for large files when a session is configured', () => {
    expect(
      shouldUseNativeEngine(
        { size: NATIVE_LARGE_FILE_THRESHOLD_BYTES - 1 },
        SESSION
      )
    ).toBe(false);
    expect(
      shouldUseNativeEngine(
        { size: NATIVE_LARGE_FILE_THRESHOLD_BYTES },
        SESSION
      )
    ).toBe(true);
    expect(
      shouldUseNativeEngine(
        { size: NATIVE_LARGE_FILE_THRESHOLD_BYTES * 2 },
        null
      )
    ).toBe(false);
  });

  it('uses native for a large batch based on total input size', () => {
    const half = NATIVE_LARGE_FILE_THRESHOLD_BYTES / 2;
    expect(
      shouldUseNativeEngineForFiles([{ size: half }, { size: half }], SESSION)
    ).toBe(true);
    expect(
      shouldUseNativeEngineForFiles(
        [{ size: half - 1 }, { size: half - 1 }],
        SESSION
      )
    ).toBe(false);
  });
});

describe('NativeEngineClient', () => {
  it('reads available native image capabilities', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        engines: [{ name: 'opencv', version: '5.1.0', available: true }],
        operations: [
          {
            id: 'image.deskew-png',
            engine: 'opencv',
            inputKind: 'image',
            outputKind: 'image',
          },
        ],
      })
    );
    const client = new NativeEngineClient(
      SESSION,
      fetchMock as unknown as typeof fetch
    );

    await expect(client.getCapabilities()).resolves.toMatchObject({
      engines: [{ name: 'opencv', available: true }],
      operations: [{ id: 'image.deskew-png', inputKind: 'image' }],
    });
  });

  it('uploads, runs, downloads, and cleans up a browser-managed task', async () => {
    const uploadId = '11111111-1111-4111-8111-111111111111';
    const secondUploadId = '22222222-2222-4222-8222-222222222222';
    let createdTaskBody: Record<string, unknown> | undefined;
    const progressEvents: Array<{ percent: number; stage: string }> = [];
    const fetchMock = vi.fn(
      async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1]
      ) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        expect(new Headers(init?.headers).get('Authorization')).toBe(
          `Bearer ${SESSION.token}`
        );

        if (method === 'POST' && url.pathname === '/v1/uploads') {
          const name = url.searchParams.get('name');
          expect(['large.pdf', 'appendix.pdf']).toContain(name);
          expect(init?.body).toBeInstanceOf(File);
          expect(new Headers(init?.headers).get('Content-Type')).toBe(
            'application/pdf'
          );
          return Response.json(
            {
              uploadId: name === 'large.pdf' ? uploadId : secondUploadId,
              name,
              size: 5,
              sha256: 'a'.repeat(64),
            },
            { status: 201 }
          );
        }
        if (method === 'POST' && url.pathname === '/v1/tasks') {
          createdTaskBody = JSON.parse(String(init?.body));
          return Response.json(
            { id: uploadId, status: 'queued' },
            { status: 202 }
          );
        }
        if (method === 'GET' && url.pathname === `/v1/tasks/${uploadId}`) {
          return Response.json({
            id: uploadId,
            status: 'succeeded',
            progress: {
              percent: 50,
              stage: 'merge',
              message: '正在合并 PDF。',
            },
            result: {
              type: 'file',
              file: {
                name: 'merged.pdf',
                size: 5,
                sha256: 'b'.repeat(64),
              },
            },
          });
        }
        if (
          method === 'GET' &&
          url.pathname === `/v1/tasks/${uploadId}/result`
        ) {
          return new Response(new Uint8Array([37, 80, 68, 70, 45]), {
            headers: { 'Content-Type': 'application/pdf' },
          });
        }
        if (method === 'DELETE' && url.pathname === `/v1/tasks/${uploadId}`) {
          return Response.json({ deleted: true });
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      }
    );

    const client = new NativeEngineClient(
      SESSION,
      fetchMock as unknown as typeof fetch
    );
    const result = await client.processFiles(
      'pdf.merge',
      [
        new File([new Uint8Array([37, 80, 68, 70, 45])], 'large.pdf'),
        new File([new Uint8Array([37, 80, 68, 70, 45])], 'appendix.pdf'),
      ],
      {
        outputName: 'merged.pdf',
        onProgress: (event) =>
          progressEvents.push({
            percent: event.percent,
            stage: event.stage,
          }),
      }
    );

    expect(result.type).toBe('file');
    if (result.type !== 'file') return;
    expect(result.filename).toBe('merged.pdf');
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(
      new Uint8Array([37, 80, 68, 70, 45])
    );
    expect(createdTaskBody).toMatchObject({
      operation: 'pdf.merge',
      uploadIds: [uploadId, secondUploadId],
      outputName: 'merged.pdf',
    });
    expect(createdTaskBody).not.toHaveProperty('outputDirectory');
    expect(progressEvents).toContainEqual({ percent: 16, stage: 'upload' });
    expect(progressEvents).toContainEqual({ percent: 57, stage: 'merge' });
    expect(progressEvents).toContainEqual({ percent: 96, stage: 'download' });
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          (init?.method ?? 'GET') === 'DELETE' &&
          new URL(String(input)).pathname === `/v1/tasks/${uploadId}`
      )
    ).toBe(true);
  });

  it('uploads image files with their image MIME type', async () => {
    const uploadId = '33333333-3333-4333-8333-333333333333';
    let uploadedContentType: string | null = null;
    const fetchMock = vi.fn(
      async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1]
      ) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (method === 'POST' && url.pathname === '/v1/uploads') {
          uploadedContentType = new Headers(init?.headers).get('Content-Type');
          return Response.json({ uploadId }, { status: 201 });
        }
        if (method === 'POST' && url.pathname === '/v1/tasks') {
          return Response.json({ id: uploadId, status: 'queued' });
        }
        if (method === 'GET' && url.pathname === `/v1/tasks/${uploadId}`) {
          return Response.json({
            id: uploadId,
            status: 'succeeded',
            result: {
              type: 'file',
              file: {
                name: 'photo-compressed.webp',
                size: 3,
                sha256: 'c'.repeat(64),
              },
            },
          });
        }
        if (
          method === 'GET' &&
          url.pathname === `/v1/tasks/${uploadId}/result`
        ) {
          return new Response(new Uint8Array([82, 73, 70, 70]), {
            headers: { 'Content-Type': 'image/webp' },
          });
        }
        if (method === 'DELETE' && url.pathname === `/v1/tasks/${uploadId}`) {
          return Response.json({ deleted: true });
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      }
    );

    const result = await new NativeEngineClient(
      SESSION,
      fetchMock as unknown as typeof fetch
    ).processFiles(
      'image.resize-webp',
      [new File([new Uint8Array([1, 2, 3])], 'photo.jpg')],
      { options: { maxEdge: 1200, quality: 75 } }
    );

    expect(uploadedContentType).toBe('image/jpeg');
    expect(result).toMatchObject({
      type: 'file',
      filename: 'photo-compressed.webp',
    });
  });

  it('cancels and removes a native task when the caller aborts', async () => {
    const taskId = '44444444-4444-4444-8444-444444444444';
    const uploadId = '55555555-5555-4555-8555-555555555555';
    const controller = new AbortController();
    let cancelRequested = false;
    const fetchMock = vi.fn(
      async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1]
      ) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (method === 'POST' && url.pathname === '/v1/uploads') {
          return Response.json({ uploadId }, { status: 201 });
        }
        if (method === 'POST' && url.pathname === '/v1/tasks') {
          return Response.json(
            { id: taskId, status: 'queued' },
            { status: 202 }
          );
        }
        if (
          method === 'POST' &&
          url.pathname === `/v1/tasks/${taskId}/cancel`
        ) {
          cancelRequested = true;
          return Response.json(
            { id: taskId, status: 'cancelling' },
            { status: 202 }
          );
        }
        if (method === 'GET' && url.pathname === `/v1/tasks/${taskId}`) {
          if (cancelRequested) {
            return Response.json({ id: taskId, status: 'cancelled' });
          }
          controller.abort();
          return Response.json({ id: taskId, status: 'queued' });
        }
        if (method === 'DELETE' && url.pathname === `/v1/tasks/${taskId}`) {
          return Response.json({ deleted: true });
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      }
    );

    await expect(
      new NativeEngineClient(
        SESSION,
        fetchMock as unknown as typeof fetch
      ).processFiles(
        'pdf.optimize',
        [new File([new Uint8Array([37, 80, 68, 70, 45])], 'large.pdf')],
        { signal: controller.signal }
      )
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          init?.method === 'POST' &&
          new URL(String(input)).pathname === `/v1/tasks/${taskId}/cancel`
      )
    ).toBe(true);
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          init?.method === 'DELETE' &&
          new URL(String(input)).pathname === `/v1/tasks/${taskId}`
      )
    ).toBe(true);
  });
});
