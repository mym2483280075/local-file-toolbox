export interface NativeEngineSession {
  baseUrl: string;
  token: string;
}

export interface NativeEngineTask {
  id: string;
  status:
    | 'queued'
    | 'running'
    | 'cancelling'
    | 'succeeded'
    | 'failed'
    | 'cancelled'
    | 'interrupted';
  error?: { code: string; message: string } | null;
  progress?: NativeEngineProgress | null;
  result?: {
    type: 'file' | 'report';
    file?: { name: string; size: number; sha256: string };
    report?: string;
  } | null;
}

export interface NativeEngineProgress {
  percent: number;
  stage: string;
  message: string;
}

export interface NativeEngineCapabilities {
  engines: Array<{
    name: string;
    version: string;
    available: boolean;
  }>;
  operations: Array<{
    id: string;
    engine: string;
    inputKind: 'pdf' | 'image' | 'mixed';
    outputKind: 'pdf' | 'image' | 'zip' | null;
  }>;
}

export type NativeEngineResult =
  | {
      type: 'file';
      blob: Blob;
      filename: string;
      sha256: string;
      report?: string;
    }
  | { type: 'report'; report: string };

const SESSION_STORAGE_KEY = 'local-file-toolbox-native-engine';
const SESSION_HASH_KEY = 'native-engine';
const TASK_TIMEOUT_MS = 30 * 60 * 1000;
const POLL_INTERVAL_MS = 250;
const TERMINAL_TASK_STATUSES = new Set<NativeEngineTask['status']>([
  'succeeded',
  'failed',
  'cancelled',
  'interrupted',
]);

// ponytail: fixed size threshold; replace with memory/capability probing after
// real-device benchmarks cover WASM peak memory.
export const NATIVE_LARGE_FILE_THRESHOLD_BYTES = 16 * 1024 * 1024;

export class NativeEngineError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number
  ) {
    super(message);
    this.name = 'NativeEngineError';
  }
}

export function validateNativeEngineSession(
  value: unknown
): NativeEngineSession | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<NativeEngineSession>;
  if (
    typeof candidate.baseUrl !== 'string' ||
    typeof candidate.token !== 'string' ||
    candidate.token.length < 32 ||
    candidate.token.length > 256 ||
    !/^[A-Za-z0-9_-]+$/.test(candidate.token)
  ) {
    return null;
  }

  try {
    const url = new URL(candidate.baseUrl);
    if (
      url.protocol !== 'http:' ||
      url.hostname !== '127.0.0.1' ||
      !url.port ||
      url.username ||
      url.password ||
      (url.pathname !== '/' && url.pathname !== '') ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    return { baseUrl: url.origin, token: candidate.token };
  } catch {
    return null;
  }
}

export function readNativeEngineSession(
  scope: Window = window
): NativeEngineSession | null {
  const injected = findInjectedNativeEngineSession(scope);
  if (injected) return injected;

  const fromHash = readSessionFromHash(scope);
  if (fromHash) {
    try {
      scope.sessionStorage.setItem(
        SESSION_STORAGE_KEY,
        JSON.stringify(fromHash)
      );
    } catch {
      // In-memory use still works when storage is unavailable.
    }
    if (!removeSessionHash(scope)) {
      clearNativeEngineSession(scope);
      return null;
    }
    return fromHash;
  }

  try {
    const stored = scope.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!stored) return null;
    const session = validateNativeEngineSession(JSON.parse(stored));
    if (!session) scope.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    return session;
  } catch {
    return null;
  }
}

export function clearNativeEngineSession(scope: Window = window) {
  try {
    delete scope.__LOCAL_FILE_TOOLBOX_ENGINE__;
  } catch {
    // Context-bridge properties may be non-configurable.
  }
  try {
    scope.sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Nothing else is required when storage is unavailable.
  }
}

export function shouldUseNativeEngine(
  file: Pick<File, 'size'>,
  session: NativeEngineSession | null = readNativeEngineSession()
): boolean {
  return Boolean(session && file.size >= NATIVE_LARGE_FILE_THRESHOLD_BYTES);
}

export function shouldUseNativeEngineForFiles(
  files: Pick<File, 'size'>[],
  session: NativeEngineSession | null = readNativeEngineSession()
): boolean {
  return Boolean(
    session &&
    files.reduce((total, file) => total + file.size, 0) >=
      NATIVE_LARGE_FILE_THRESHOLD_BYTES
  );
}

export class NativeEngineClient {
  constructor(
    readonly session: NativeEngineSession,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  async getCapabilities(): Promise<NativeEngineCapabilities> {
    const response = await this.request('/v1/capabilities');
    return (await response.json()) as NativeEngineCapabilities;
  }

  async processFiles(
    operation: string,
    files: File[],
    {
      outputName,
      options,
      signal,
      onProgress,
    }: {
      outputName?: string;
      options?: Record<string, unknown>;
      signal?: AbortSignal;
      onProgress?: (progress: NativeEngineProgress) => void;
    } = {}
  ): Promise<NativeEngineResult> {
    if (files.length === 0) throw new Error('At least one file is required.');
    const uploadIds: string[] = [];
    let task: NativeEngineTask | null = null;

    try {
      onProgress?.({
        percent: 0,
        stage: 'upload',
        message: '正在准备上传。',
      });
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        const upload = await this.uploadFile(file, signal);
        uploadIds.push(upload.uploadId);
        onProgress?.({
          percent: Math.round(((index + 1) / (files.length + 1)) * 16),
          stage: 'upload',
          message: `正在上传 ${index + 1}/${files.length}：${file.name}`,
        });
      }
      onProgress?.({
        percent: 16,
        stage: 'upload',
        message: '文件上传完成，正在创建本机任务。',
      });
      task = await this.createTask(
        {
          operation,
          uploadIds,
          ...(outputName ? { outputName } : {}),
          ...(options ? { options } : {}),
        },
        signal
      );
      onProgress?.({
        percent: 18,
        stage: 'queued',
        message: '文件已上传，等待本机处理。',
      });
      task = await this.waitForTask(task.id, signal, onProgress);
      if (task.status !== 'succeeded' || !task.result) {
        throw new NativeEngineError(
          task.error?.message ?? 'Native task did not succeed.',
          task.error?.code ?? 'NATIVE_TASK_FAILED',
          500
        );
      }

      onProgress?.({
        percent: 96,
        stage: 'download',
        message: '正在下载处理结果。',
      });
      const resultResponse = await this.request(`/v1/tasks/${task.id}/result`, {
        signal,
      });
      if (task.result.type === 'report') {
        return {
          type: 'report',
          report: task.result.report ?? (await resultResponse.text()),
        };
      }
      if (!task.result.file) {
        throw new NativeEngineError(
          'Native task result is missing file metadata.',
          'INVALID_NATIVE_RESULT',
          500
        );
      }
      return {
        type: 'file',
        blob: await resultResponse.blob(),
        filename: task.result.file.name,
        sha256: task.result.file.sha256,
        report: task.result.report,
      };
    } finally {
      if (task) {
        await this.cleanupTask(task).catch(() => {});
      } else {
        await Promise.all(
          uploadIds.map((id) => this.deleteUpload(id).catch(() => {}))
        );
      }
    }
  }

  private async uploadFile(
    file: File,
    signal?: AbortSignal
  ): Promise<{ uploadId: string }> {
    const response = await this.request(
      `/v1/uploads?name=${encodeURIComponent(file.name)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': nativeUploadContentType(file) },
        body: file,
        signal,
      }
    );
    return (await response.json()) as { uploadId: string };
  }

  private async createTask(
    body: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<NativeEngineTask> {
    const response = await this.request('/v1/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    return (await response.json()) as NativeEngineTask;
  }

  private async waitForTask(
    id: string,
    signal?: AbortSignal,
    onProgress?: (progress: NativeEngineProgress) => void
  ): Promise<NativeEngineTask> {
    const deadline = Date.now() + TASK_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const response = await this.request(`/v1/tasks/${id}`, { signal });
      const task = (await response.json()) as NativeEngineTask;
      if (task.progress) {
        onProgress?.({
          ...task.progress,
          percent: Math.max(
            18,
            Math.min(95, Math.round(18 + task.progress.percent * 0.78))
          ),
        });
      }
      if (TERMINAL_TASK_STATUSES.has(task.status)) {
        return task;
      }
      await delay(POLL_INTERVAL_MS, signal);
    }
    throw new NativeEngineError(
      'Native task timed out.',
      'NATIVE_TASK_TIMEOUT',
      504
    );
  }

  private deleteTask(id: string): Promise<Response> {
    return this.request(`/v1/tasks/${id}`, { method: 'DELETE' });
  }

  private deleteUpload(id: string): Promise<Response> {
    return this.request(`/v1/uploads/${id}`, { method: 'DELETE' });
  }

  private async cleanupTask(task: NativeEngineTask) {
    let current = task;
    if (!TERMINAL_TASK_STATUSES.has(current.status)) {
      await this.request(`/v1/tasks/${current.id}/cancel`, {
        method: 'POST',
      }).catch(() => {});
      for (let attempt = 0; attempt < 40; attempt += 1) {
        try {
          const response = await this.request(`/v1/tasks/${current.id}`);
          current = (await response.json()) as NativeEngineTask;
          if (TERMINAL_TASK_STATUSES.has(current.status)) break;
        } catch {
          break;
        }
        await delay(POLL_INTERVAL_MS);
      }
    }
    if (TERMINAL_TASK_STATUSES.has(current.status)) {
      await this.deleteTask(current.id);
    }
  }

  private async request(
    route: string,
    init: NonNullable<Parameters<typeof fetch>[1]> = {}
  ): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${this.session.token}`);
    const response = await this.fetchImpl(`${this.session.baseUrl}${route}`, {
      ...init,
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers,
    });
    if (!response.ok) {
      if (response.status === 401) clearNativeEngineSession();
      let payload: {
        error?: { code?: string; message?: string };
      } | null = null;
      try {
        payload = (await response.json()) as typeof payload;
      } catch {
        // The status code remains actionable when the body is not JSON.
      }
      throw new NativeEngineError(
        payload?.error?.message ?? `Native engine HTTP ${response.status}.`,
        payload?.error?.code ?? 'NATIVE_ENGINE_HTTP_ERROR',
        response.status
      );
    }
    return response;
  }
}

function nativeUploadContentType(file: File): string {
  if (file.type) return file.type;
  const extension = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  if (extension === 'png') return 'image/png';
  if (extension === 'webp') return 'image/webp';
  return 'application/pdf';
}

function findInjectedNativeEngineSession(
  scope: Window
): NativeEngineSession | null {
  let current: Window | null = scope;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    try {
      const candidate = validateNativeEngineSession(
        current.__LOCAL_FILE_TOOLBOX_ENGINE__
      );
      if (candidate) return candidate;
      const parent = current.parent;
      if (!parent || parent === current) break;
      current = parent;
    } catch {
      break;
    }
  }
  return null;
}

function readSessionFromHash(scope: Window): NativeEngineSession | null {
  const params = new URLSearchParams(scope.location.hash.slice(1));
  const encoded = params.get(SESSION_HASH_KEY);
  if (!encoded) return null;
  try {
    const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(
      normalized.length + ((4 - (normalized.length % 4)) % 4),
      '='
    );
    const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
    return validateNativeEngineSession(
      JSON.parse(new TextDecoder().decode(bytes))
    );
  } catch {
    return null;
  }
}

function removeSessionHash(scope: Window): boolean {
  const url = new URL(scope.location.href);
  const params = new URLSearchParams(url.hash.slice(1));
  params.delete(SESSION_HASH_KEY);
  const remaining = params.toString();
  url.hash = remaining ? `#${remaining}` : '';
  try {
    scope.history.replaceState(null, '', url);
    return true;
  } catch {
    return false;
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}
