import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  copyFile,
  lstat,
  link,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import JSZip from 'jszip';
import { EngineError, EngineManager, OPERATIONS, hashFile } from './engine.mjs';

const BODY_LIMIT = 64 * 1024;
const DEFAULT_MAX_UPLOAD_BYTES = 512 * 1024 * 1024;
const MAX_SUBMISSION_RASTER_PAGES = 500;
const MAX_PDF_INSPECT_PAGES = 2000;
const WINDOWS_INVALID_FILENAME_CHARACTERS = /[<>:"/\\|?*\u0000-\u001f]/;
const RESERVED_WINDOWS_NAMES = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  ...Array.from({ length: 9 }, (_, index) => `com${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `lpt${index + 1}`),
  'com¹',
  'com²',
  'com³',
  'lpt¹',
  'lpt²',
  'lpt³',
]);
const PDF_HEADER = Buffer.from('%PDF-');
const RETRYABLE = new Set(['failed', 'cancelled', 'interrupted']);
const MEDIA_TYPES = Object.freeze({
  '.pdf': { kind: 'pdf', mimeType: 'application/pdf' },
  '.jpg': { kind: 'image', mimeType: 'image/jpeg' },
  '.jpeg': { kind: 'image', mimeType: 'image/jpeg' },
  '.png': { kind: 'image', mimeType: 'image/png' },
  '.webp': { kind: 'image', mimeType: 'image/webp' },
});
const CONTENT_TYPE_ALIASES = new Map([
  ['application/pdf', 'application/pdf'],
  ['image/jpeg', 'image/jpeg'],
  ['image/jpg', 'image/jpeg'],
  ['image/png', 'image/png'],
  ['image/webp', 'image/webp'],
  ['application/octet-stream', null],
]);

export class ServiceError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message);
    this.name = 'ServiceError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export async function createEngineService({
  inputRoots,
  outputRoot,
  stateDir,
  token = randomBytes(32).toString('base64url'),
  allowedOrigins = [],
  manifestPath,
  engineRoot,
  engineOverrides = {},
  port = 0,
  executionTimeoutMs,
  maxUploadBytes = DEFAULT_MAX_UPLOAD_BYTES,
  networkSandbox = process.platform === 'win32',
} = {}) {
  if (!Array.isArray(inputRoots) || inputRoots.length === 0) {
    throw new ServiceError(
      'INPUT_ROOT_REQUIRED',
      'At least one input root is required.'
    );
  }
  if (!outputRoot || !stateDir) {
    throw new ServiceError(
      'CONFIGURATION_REQUIRED',
      'outputRoot and stateDir are required.'
    );
  }
  if (!Number.isSafeInteger(maxUploadBytes) || maxUploadBytes <= 0) {
    throw new ServiceError(
      'INVALID_UPLOAD_LIMIT',
      'maxUploadBytes must be a positive integer.'
    );
  }

  const inputRootPaths = await Promise.all(
    inputRoots.map((root) => resolveDirectory(root, 'input root'))
  );
  const outputRootPath = await resolveDirectory(outputRoot, 'output root');
  const stateRootPath = path.resolve(stateDir);
  await mkdir(stateRootPath, { recursive: true, mode: 0o700 });
  await ensureRealDirectory(stateRootPath, 'state directory');
  const uploadsRootPath = path.join(stateRootPath, 'uploads');
  const managedOutputRootPath = path.join(stateRootPath, 'browser-output');
  const sandboxWorkDir = path.join(stateRootPath, 'sandbox-tmp');
  await Promise.all([
    mkdir(uploadsRootPath, { recursive: true, mode: 0o700 }),
    mkdir(managedOutputRootPath, { recursive: true, mode: 0o700 }),
    mkdir(sandboxWorkDir, { recursive: true, mode: 0o700 }),
  ]);
  const [uploadsRootRealPath, managedOutputRootRealPath] = await Promise.all([
    realpath(uploadsRootPath),
    realpath(managedOutputRootPath),
  ]);

  const engineManager = new EngineManager({
    manifestPath,
    engineRoot,
    overrides: engineOverrides,
    timeoutMs: executionTimeoutMs,
    networkSandbox,
    sandboxWorkDir,
    sandboxReadRoots: [
      ...inputRootPaths,
      outputRootPath,
      uploadsRootRealPath,
      managedOutputRootRealPath,
    ],
    sandboxWriteRoots: [
      outputRootPath,
      managedOutputRootRealPath,
      sandboxWorkDir,
    ],
  });
  const taskManager = new TaskManager(stateRootPath);
  await Promise.all([engineManager.initialize(), taskManager.initialize()]);

  const allowedOriginSet = new Set(allowedOrigins);
  const queue = [];
  let activeTask = null;
  let acceptingTasks = true;
  let serverPort = port;
  let baseUrl = null;
  let startedAt = null;
  let pumps = Promise.resolve();

  const server = http.createServer((request, response) => {
    void handleRequest(request, response);
  });

  async function handleRequest(request, response) {
    setSecurityHeaders(response);
    try {
      validateHost(request);
      const origin = request.headers.origin;
      if (origin && !allowedOriginSet.has(origin)) {
        throw new ServiceError(
          'ORIGIN_FORBIDDEN',
          'Request origin is not allowed.',
          403
        );
      }
      if (origin) {
        response.setHeader('Access-Control-Allow-Origin', origin);
        response.setHeader('Vary', 'Origin');
      }

      if (request.method === 'OPTIONS') {
        response.setHeader(
          'Access-Control-Allow-Methods',
          'GET, POST, DELETE, OPTIONS'
        );
        response.setHeader(
          'Access-Control-Allow-Headers',
          'Authorization, Content-Type'
        );
        response.setHeader('Access-Control-Max-Age', '600');
        response.writeHead(204);
        response.end();
        return;
      }

      authenticate(request, token);

      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (request.method === 'GET' && url.pathname === '/v1/health') {
        sendJson(response, 200, {
          status: 'ok',
          protocolVersion: 1,
          startedAt,
          uptimeSeconds: Math.floor(
            (Date.now() - Date.parse(startedAt)) / 1000
          ),
        });
        return;
      }

      if (request.method === 'GET' && url.pathname === '/v1/capabilities') {
        sendJson(response, 200, {
          ...engineManager.capabilities(),
          limits: { maxUploadBytes },
        });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/v1/uploads') {
        const upload = await receiveManagedUpload(
          request,
          url.searchParams.get('name'),
          uploadsRootRealPath,
          maxUploadBytes
        );
        sendJson(response, 201, upload);
        return;
      }

      if (request.method === 'POST' && url.pathname === '/v1/tasks') {
        const body = await readJsonBody(request);
        const task = await createTask(body);
        sendJson(response, 202, publicTask(task));
        return;
      }

      const taskMatch = url.pathname.match(/^\/v1\/tasks\/([^/]+)$/);
      if (request.method === 'GET' && taskMatch) {
        const task = await getTaskOrThrow(taskMatch[1]);
        sendJson(response, 200, publicTask(task));
        return;
      }
      if (request.method === 'DELETE' && taskMatch) {
        await deleteTask(taskMatch[1]);
        sendJson(response, 200, { deleted: true });
        return;
      }

      const cancelMatch = url.pathname.match(/^\/v1\/tasks\/([^/]+)\/cancel$/);
      if (request.method === 'POST' && cancelMatch) {
        const task = await cancelTask(cancelMatch[1]);
        sendJson(response, 202, publicTask(task));
        return;
      }

      const retryMatch = url.pathname.match(/^\/v1\/tasks\/([^/]+)\/retry$/);
      if (request.method === 'POST' && retryMatch) {
        const task = await retryTask(retryMatch[1]);
        sendJson(response, 202, publicTask(task));
        return;
      }

      const resultMatch = url.pathname.match(/^\/v1\/tasks\/([^/]+)\/result$/);
      if (request.method === 'GET' && resultMatch) {
        await sendTaskResult(resultMatch[1], response);
        return;
      }

      const uploadMatch = url.pathname.match(/^\/v1\/uploads\/([^/]+)$/);
      if (request.method === 'DELETE' && uploadMatch) {
        await deleteUpload(uploadMatch[1]);
        sendJson(response, 200, { deleted: true });
        return;
      }

      throw new ServiceError('NOT_FOUND', 'Route not found.', 404);
    } catch (error) {
      const serviceError = normalizeError(error);
      if (serviceError.code === 'INTERNAL_ERROR') {
        console.error('native-service request failed', error);
      }
      if (!response.headersSent) {
        sendJson(response, serviceError.status, {
          error: {
            code: serviceError.code,
            message: serviceError.message,
            ...(serviceError.details ? { details: serviceError.details } : {}),
          },
        });
      } else {
        response.destroy();
      }
    }
  }

  async function createTask(body) {
    if (!acceptingTasks) {
      throw new ServiceError(
        'SERVICE_CLOSING',
        'The native engine service is shutting down.',
        503
      );
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ServiceError('INVALID_REQUEST', 'JSON body must be an object.');
    }
    if (typeof body.operation !== 'string' || !OPERATIONS[body.operation]) {
      throw new ServiceError(
        'UNKNOWN_OPERATION',
        'The requested native operation is not supported.'
      );
    }
    const definition = OPERATIONS[body.operation];
    const inputKind = definition.inputKind ?? 'pdf';
    let options = {};
    if (definition.validateOptions) {
      try {
        options = definition.validateOptions(body.options ?? {});
      } catch (error) {
        throw new ServiceError(
          error instanceof EngineError ? error.code : 'INVALID_OPTIONS',
          error instanceof Error ? error.message : 'Invalid operation options.'
        );
      }
    } else if (body.options !== undefined) {
      if (
        !body.options ||
        typeof body.options !== 'object' ||
        Array.isArray(body.options) ||
        Object.keys(body.options).length > 0
      ) {
        throw new ServiceError(
          'UNSUPPORTED_OPTIONS',
          'This operation does not accept options.'
        );
      }
    }

    const engine = engineManager.getEngine(definition.engine);
    if (definition.workflow === 'submission.prepare') {
      const requiredEngines = [
        'opencv',
        'qpdf',
        'pikepdf',
        ...(options.ocr || options.normalizePdf ? ['ocrmypdf'] : []),
      ];
      for (const requiredEngine of requiredEngines) {
        if (!engineManager.hasEngine(requiredEngine)) {
          throw new ServiceError(
            'WORKFLOW_ENGINE_UNAVAILABLE',
            `Submission preparation requires ${requiredEngine}.`,
            503
          );
        }
      }
    }
    const hasInputPaths = body.inputPaths !== undefined;
    const hasUploadIds = body.uploadIds !== undefined;
    if (hasInputPaths === hasUploadIds) {
      throw new ServiceError(
        'INPUT_SOURCE_REQUIRED',
        'Provide either inputPaths or uploadIds, but not both.'
      );
    }
    const requestedInputs = hasUploadIds ? body.uploadIds : body.inputPaths;
    if (
      !Array.isArray(requestedInputs) ||
      requestedInputs.length < definition.minInputs ||
      requestedInputs.length > definition.maxInputs
    ) {
      throw new ServiceError(
        'INVALID_INPUT_COUNT',
        `${body.operation} expects ${definition.minInputs}-${definition.maxInputs} inputs.`
      );
    }

    const inputs = [];
    const seenInputs = new Set();
    for (const requestedInput of requestedInputs) {
      let input;
      if (hasUploadIds) {
        if (!isTaskId(requestedInput)) {
          throw new ServiceError('INVALID_UPLOAD_ID', 'Upload ID is invalid.');
        }
        input = await resolveUploadedInput(requestedInput, inputKind);
        input = { ...input, source: 'upload', uploadId: requestedInput };
      } else {
        input = await resolveTaskInput(
          requestedInput,
          inputRootPaths,
          inputKind
        );
        input = { ...input, source: 'path' };
      }
      const identity = comparablePath(input.path);
      if (seenInputs.has(identity)) {
        throw new ServiceError(
          'DUPLICATE_INPUT',
          'The same input file was supplied more than once.'
        );
      }
      seenInputs.add(identity);
      inputs.push(input);
    }

    let outputDirectory = null;
    let outputName = null;
    let managedOutput = false;
    const outputExtension = definition.outputExtension ?? '.pdf';
    if (definition.output) {
      if (body.outputDirectory === undefined && !hasUploadIds) {
        throw new ServiceError(
          'OUTPUT_DIRECTORY_REQUIRED',
          'Path-based operations require outputDirectory.'
        );
      }
      outputDirectory = await resolveDirectory(
        body.outputDirectory ?? managedOutputRootRealPath,
        'output directory',
        body.outputDirectory === undefined
          ? managedOutputRootRealPath
          : outputRootPath
      );
      managedOutput = body.outputDirectory === undefined;
      outputName = normalizeOutputName(
        body.outputName ??
          deriveOutputName(
            inputs[0].originalName ?? inputs[0].path,
            definition.defaultSuffix,
            outputExtension
          ),
        outputExtension
      );
      const inputIdentities = new Set(
        inputs.map((input) => comparablePath(input.path))
      );
      if (
        inputIdentities.has(
          comparablePath(path.join(outputDirectory, outputName))
        )
      ) {
        throw new ServiceError(
          'OUTPUT_OVERWRITES_INPUT',
          'The requested output name would overwrite an input file.'
        );
      }
    } else if (body.outputDirectory || body.outputName) {
      throw new ServiceError(
        'OUTPUT_NOT_ALLOWED',
        'This operation does not produce an output file.'
      );
    }

    const task = await taskManager.create({
      operation: body.operation,
      engine: { name: engine.name, version: engine.version },
      inputs,
      outputDirectory,
      outputName,
      managedOutput,
      options,
      outputExtension,
    });
    enqueueTask(task.id);
    return task;
  }

  async function getTaskOrThrow(id) {
    if (!isTaskId(id)) {
      throw new ServiceError('TASK_NOT_FOUND', 'Task not found.', 404);
    }
    const task = await taskManager.get(id);
    if (!task) {
      throw new ServiceError('TASK_NOT_FOUND', 'Task not found.', 404);
    }
    return task;
  }

  async function deleteTask(id) {
    const task = await getTaskOrThrow(id);
    if (['queued', 'running', 'cancelling'].includes(task.status)) {
      throw new ServiceError(
        'TASK_NOT_FINISHED',
        'Cancel the task before deleting it.',
        409
      );
    }

    if (
      task.request.managedOutput &&
      task.result?.file?.path &&
      isWithin(managedOutputRootRealPath, task.result.file.path)
    ) {
      await rm(task.result.file.path, { force: true }).catch(() => {});
    }
    const uploadIds = new Set(
      task.request.inputs
        .filter(
          (input) => input.source === 'upload' && isTaskId(input.uploadId)
        )
        .map((input) => input.uploadId)
    );
    await taskManager.delete(id);
    for (const uploadId of uploadIds) {
      if (!taskManager.isUploadReferenced(uploadId)) {
        await deleteManagedUploadFiles(uploadId).catch(() => {});
      }
    }
  }

  async function findUploadFiles(id) {
    const prefix = `${id}.`;
    const entries = await readdir(uploadsRootRealPath, { withFileTypes: true });
    return entries
      .filter(
        (entry) =>
          entry.isFile() &&
          entry.name.startsWith(prefix) &&
          Boolean(MEDIA_TYPES[path.extname(entry.name).toLowerCase()])
      )
      .map((entry) => path.join(uploadsRootRealPath, entry.name));
  }

  function uploadMetadataPath(id) {
    return path.join(uploadsRootRealPath, `${id}.meta.json`);
  }

  async function deleteManagedUploadFiles(id) {
    const uploads = await findUploadFiles(id);
    await Promise.all([
      ...uploads.map((uploadPath) => rm(uploadPath, { force: true })),
      rm(uploadMetadataPath(id), { force: true }),
    ]);
  }

  async function resolveUploadedInput(id, inputKind) {
    const uploads = await findUploadFiles(id);
    if (uploads.length === 0) {
      throw new ServiceError('UPLOAD_NOT_FOUND', 'Upload not found.', 404);
    }
    if (uploads.length > 1) {
      throw new ServiceError(
        'UPLOAD_AMBIGUOUS',
        'More than one managed file exists for this upload.',
        409
      );
    }
    const input = await resolveTaskInput(
      uploads[0],
      [uploadsRootRealPath],
      inputKind
    );
    const metadata = await readFile(uploadMetadataPath(id), 'utf8')
      .then((value) => JSON.parse(value))
      .catch(() => null);
    return {
      ...input,
      originalName:
        typeof metadata?.name === 'string'
          ? metadata.name
          : path.basename(input.path),
    };
  }

  async function deleteUpload(id) {
    if (!isTaskId(id)) {
      throw new ServiceError('UPLOAD_NOT_FOUND', 'Upload not found.', 404);
    }
    if (taskManager.isUploadReferenced(id)) {
      throw new ServiceError(
        'UPLOAD_IN_USE',
        'Upload is still referenced by a task.',
        409
      );
    }
    await deleteManagedUploadFiles(id);
  }

  async function cancelTask(id) {
    const task = await getTaskOrThrow(id);
    if (task.status === 'queued') {
      removeQueuedTask(task.id);
      const cancelled = await taskManager.updateIf(task.id, ['queued'], {
        status: 'cancelled',
        finishedAt: new Date().toISOString(),
      });
      if (cancelled) return cancelled;
      const current = await getTaskOrThrow(id);
      if (current.status === 'cancelled') return current;
      if (current.status === 'running') return cancelRunningTask(current);
      if (current.status === 'cancelling') return current;
      throw new ServiceError(
        'TASK_NOT_CANCELLABLE',
        `Task cannot be cancelled from status ${current.status}.`,
        409
      );
    }
    if (task.status === 'running') {
      const updated = await cancelRunningTask(task);
      if (updated) return updated;
      return getTaskOrThrow(id);
    }
    if (task.status === 'cancelling') return task;
    throw new ServiceError(
      'TASK_NOT_CANCELLABLE',
      `Task cannot be cancelled from status ${task.status}.`,
      409
    );
  }

  async function cancelRunningTask(task) {
    const updated = await taskManager.updateIf(task.id, ['running'], {
      status: 'cancelling',
    });
    if (!updated) return null;
    if (activeTask?.id === task.id) activeTask.controller.abort();
    return updated;
  }

  async function retryTask(id) {
    const task = await getTaskOrThrow(id);
    if (!RETRYABLE.has(task.status)) {
      throw new ServiceError(
        'TASK_NOT_RETRYABLE',
        `Task cannot be retried from status ${task.status}.`,
        409
      );
    }
    const updated = await taskManager.update(task.id, {
      status: 'queued',
      error: null,
      result: null,
      startedAt: null,
      finishedAt: null,
      progress: {
        percent: 0,
        stage: 'queued',
        message: '等待本机处理。',
      },
    });
    enqueueTask(updated.id);
    return updated;
  }

  async function sendTaskResult(id, response) {
    const task = await getTaskOrThrow(id);
    if (task.status !== 'succeeded' || !task.result) {
      throw new ServiceError(
        'RESULT_NOT_READY',
        'Task result is not ready.',
        409
      );
    }
    if (task.result.type === 'report') {
      sendJson(response, 200, task.result);
      return;
    }
    if (task.result.type !== 'file' || !task.result.file?.path) {
      throw new ServiceError(
        'RESULT_INVALID',
        'Task result does not contain a file.',
        500
      );
    }

    const resultPath = await resolveExistingFile(
      task.result.file.path,
      [outputRootPath, managedOutputRootRealPath],
      'result file'
    );
    const fileStat = await stat(resultPath);
    const filename = path.basename(resultPath);
    response.setHeader(
      'Content-Type',
      task.result.file.mimeType ?? 'application/pdf'
    );
    response.setHeader('Content-Length', String(fileStat.size));
    response.setHeader('Content-Disposition', contentDisposition(filename));
    response.writeHead(200);
    pipeFileResponse(resultPath, response);
  }

  function pipeFileResponse(filePath, response) {
    const stream = createReadStream(filePath);
    stream.once('error', () => {
      if (!response.destroyed) response.destroy();
    });
    response.once('close', () => {
      stream.destroy();
    });
    stream.pipe(response);
  }

  function enqueueTask(id) {
    queue.push(id);
    pumps = pumps.then(pumpQueue, pumpQueue);
  }

  function removeQueuedTask(id) {
    const index = queue.indexOf(id);
    if (index >= 0) queue.splice(index, 1);
  }

  async function pumpQueue() {
    // ponytail: one native process at a time; add bounded concurrency after
    // real memory measurements for large PDFs.
    if (activeTask || !acceptingTasks) return;
    const id = queue.shift();
    if (!id) return;
    const task = await taskManager.get(id);
    if (!task || task.status !== 'queued') {
      pumps = pumps.then(pumpQueue, pumpQueue);
      return;
    }

    const controller = new AbortController();
    activeTask = { id, controller };
    try {
      await executeTask(task, controller.signal);
    } finally {
      activeTask = null;
      if (queue.length > 0) pumps = pumps.then(pumpQueue, pumpQueue);
    }
  }

  async function executeTask(task, signal) {
    const runningTask = await taskManager.updateIf(task.id, ['queued'], {
      status: 'running',
      attempts: task.attempts + 1,
      startedAt: new Date().toISOString(),
      error: null,
      progress: {
        percent: 1,
        stage: 'starting',
        message: '正在准备本机任务。',
      },
    });
    if (!runningTask) return;
    const updateProgress = (progress) =>
      taskManager.update(task.id, { progress });

    const definition = OPERATIONS[task.request.operation];
    const inputKind = definition.inputKind ?? 'pdf';
    let temporaryOutput = null;
    let outputPath = null;
    let committedOutput = null;
    try {
      const inputs = [];
      const workflowInputs = [];
      const allowedInputRoots = [...inputRootPaths, uploadsRootRealPath];
      for (const snapshot of task.request.inputs) {
        const current = await resolveTaskInput(
          snapshot.path,
          allowedInputRoots,
          inputKind
        );
        if (
          current.size !== snapshot.size ||
          current.modifiedAt !== snapshot.modifiedAt
        ) {
          throw new ServiceError(
            'INPUT_CHANGED',
            `Input file changed before processing: ${path.basename(snapshot.path)}`,
            409
          );
        }
        inputs.push(current.path);
        workflowInputs.push({
          path: current.path,
          originalName:
            typeof snapshot.originalName === 'string'
              ? snapshot.originalName
              : path.basename(current.path),
        });
      }

      if (definition.output) {
        const outputDirectory = await resolveDirectory(
          task.request.outputDirectory,
          'output directory',
          task.request.managedOutput
            ? managedOutputRootRealPath
            : outputRootPath
        );
        const requestedName = normalizeOutputName(
          task.request.outputName,
          task.request.outputExtension ?? '.pdf'
        );
        const temporaryExtension =
          definition.outputKind === 'image'
            ? (task.request.outputExtension ?? '.img')
            : '.pdf';
        temporaryOutput = path.join(
          outputDirectory,
          `.local-file-toolbox-${task.id}-${randomUUID()}.tmp${temporaryExtension}`
        );
        outputPath = {
          temporary: temporaryOutput,
          directory: outputDirectory,
          requestedName,
        };
      }

      const engineResult =
        definition.workflow === 'submission.prepare'
          ? await prepareSubmissionWorkflow({
              engineManager,
              inputs: workflowInputs,
              outputPath: outputPath.temporary,
              outputDirectory: outputPath.directory,
              options: task.request.options,
              signal,
              onProgress: updateProgress,
            })
          : definition.bookmarkSplit
            ? await packageBookmarkSplit({
                engineManager,
                inputPath: inputs[0],
                archivePath: outputPath.temporary,
                directory: outputPath.directory,
                options: task.request.options,
                signal,
              })
            : definition.groupedSplit
              ? await packageGroupedSplit({
                  engineManager,
                  inputPath: inputs[0],
                  archivePath: outputPath.temporary,
                  directory: outputPath.directory,
                  options: task.request.options,
                  signal,
                })
              : await engineManager.runOperation(task.request.operation, {
                  inputs,
                  outputPath: outputPath?.temporary,
                  options: task.request.options,
                  signal,
                });
      throwIfCancelled(signal);

      let result;
      if (outputPath) {
        if (definition.splitPages) {
          await packageSplitPages(
            outputPath.temporary,
            outputPath.directory,
            task.request.options
          );
        }
        const outputKind =
          definition.outputKind ??
          ((task.request.outputExtension ?? '.pdf') === '.zip' ? 'zip' : 'pdf');
        const outputStat =
          outputKind === 'pdf'
            ? await validatePdfOutput(outputPath.temporary)
            : outputKind === 'image'
              ? await validateImageOutput(outputPath.temporary)
              : await validateZipOutput(outputPath.temporary);
        if (outputKind === 'pdf') {
          await verifyPdfOutput(engineManager, outputPath.temporary, signal);
        }
        throwIfCancelled(signal);
        const sha256 = await hashFile(outputPath.temporary);
        throwIfCancelled(signal);
        const finalPath = await commitOutputAtomically(
          outputPath.temporary,
          outputPath.directory,
          outputPath.requestedName
        );
        temporaryOutput = null;
        committedOutput = finalPath;
        if (signal.aborted) {
          await rm(committedOutput, { force: true }).catch(() => {});
          committedOutput = null;
          throw new ServiceError('CANCELLED', 'Task was cancelled.', 409);
        }
        result = {
          type: 'file',
          file: {
            path: finalPath,
            name: path.basename(finalPath),
            size: outputStat.size,
            sha256,
            mimeType: definition.outputMimeType ?? 'application/pdf',
          },
          report: truncateText(engineResult.stdout, 16_000),
          warnings: [
            ...(engineResult.stderr
              ? [truncateText(engineResult.stderr, 16_000)]
              : []),
            ...(engineResult.warningExit
              ? ['The engine completed with warning exit code 3.']
              : []),
          ],
        };
      } else {
        result = {
          type: 'report',
          report: truncateText(engineResult.stdout, 64_000),
          warnings: engineResult.stderr
            ? [truncateText(engineResult.stderr, 16_000)]
            : [],
        };
      }

      await taskManager.update(task.id, {
        status: 'succeeded',
        result,
        finishedAt: new Date().toISOString(),
        progress: {
          percent: 100,
          stage: 'completed',
          message: '处理完成。',
        },
      });
    } catch (error) {
      if (committedOutput) {
        await rm(committedOutput, { force: true }).catch(() => {});
      }
      if (temporaryOutput) {
        await rm(temporaryOutput, { force: true }).catch(() => {});
      }
      if (definition.splitPages && outputPath) {
        await cleanupSplitOutputs(
          outputPath.temporary,
          outputPath.directory
        ).catch(() => {});
      }
      const cancelled =
        signal.aborted ||
        (error instanceof EngineError && error.code === 'CANCELLED');
      const normalized = cancelled
        ? new ServiceError('CANCELLED', 'Task was cancelled.', 409)
        : normalizeTaskError(error);
      await taskManager.update(task.id, {
        status: cancelled ? 'cancelled' : 'failed',
        error: {
          code: normalized.code,
          message: normalized.message,
          details: normalized.details ?? null,
        },
        finishedAt: new Date().toISOString(),
      });
    }
  }

  function validateHost(request) {
    const expectedHosts = new Set([
      `127.0.0.1:${serverPort}`,
      `localhost:${serverPort}`,
    ]);
    if (!expectedHosts.has(request.headers.host)) {
      throw new ServiceError(
        'HOST_FORBIDDEN',
        'Request Host header is not allowed.',
        403
      );
    }
  }

  async function start() {
    if (baseUrl) return baseUrl;
    await new Promise((resolve, reject) => {
      const onError = (error) => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });
    const address = server.address();
    serverPort = typeof address === 'object' && address ? address.port : port;
    baseUrl = `http://127.0.0.1:${serverPort}`;
    startedAt = new Date().toISOString();
    pumps = pumps.then(pumpQueue, pumpQueue);
    return baseUrl;
  }

  async function close() {
    acceptingTasks = false;
    queue.splice(0, queue.length);
    activeTask?.controller.abort();
    await new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
    });
    await pumps.catch(() => {});
  }

  return {
    server,
    engineManager,
    taskManager,
    token,
    get baseUrl() {
      return baseUrl;
    },
    start,
    close,
  };
}

class TaskManager {
  constructor(stateDir) {
    this.tasksDir = path.join(stateDir, 'tasks');
    this.tasks = new Map();
    this.writeChains = new Map();
  }

  async initialize() {
    await mkdir(this.tasksDir, { recursive: true, mode: 0o700 });
    const entries = await readdir(this.tasksDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const id = entry.name.slice(0, -5);
      if (!isTaskId(id)) continue;
      try {
        const task = JSON.parse(
          await readFile(path.join(this.tasksDir, entry.name), 'utf8')
        );
        if (task.schemaVersion !== 1 || task.id !== id) continue;
        if (
          task.status === 'queued' ||
          task.status === 'running' ||
          task.status === 'cancelling'
        ) {
          task.status = 'interrupted';
          task.updatedAt = new Date().toISOString();
          task.finishedAt = task.updatedAt;
          task.error = {
            code: 'SERVICE_INTERRUPTED',
            message:
              'The native service stopped before this task completed. Retry it when ready.',
            details: null,
          };
          await writeJsonAtomic(this.fileFor(id), task);
        }
        this.tasks.set(id, task);
      } catch {
        // Ignore a damaged task record. User files are never stored here.
      }
    }
  }

  async create({
    operation,
    engine,
    inputs,
    outputDirectory,
    outputName,
    managedOutput,
    options,
    outputExtension,
  }) {
    const now = new Date().toISOString();
    const id = randomUUID();
    const task = {
      schemaVersion: 1,
      id,
      operation,
      status: 'queued',
      engine,
      request: {
        operation,
        inputs,
        outputDirectory,
        outputName,
        managedOutput,
        options,
        outputExtension,
      },
      attempts: 0,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      finishedAt: null,
      error: null,
      result: null,
      progress: {
        percent: 0,
        stage: 'queued',
        message: '等待本机处理。',
      },
    };
    this.tasks.set(id, task);
    await this.save(task);
    return clone(task);
  }

  async get(id) {
    const task = this.tasks.get(id);
    return task ? clone(task) : null;
  }

  async update(id, patch) {
    const current = this.tasks.get(id);
    if (!current) {
      throw new ServiceError('TASK_NOT_FOUND', 'Task not found.', 404);
    }
    const updated = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.tasks.set(id, updated);
    await this.save(updated);
    return clone(updated);
  }

  async updateIf(id, expectedStatuses, patch) {
    const current = this.tasks.get(id);
    if (!current || !expectedStatuses.includes(current.status)) return null;
    const updated = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.tasks.set(id, updated);
    await this.save(updated);
    return clone(updated);
  }

  isUploadReferenced(uploadId) {
    for (const task of this.tasks.values()) {
      if (
        task.request.inputs.some(
          (input) => input.source === 'upload' && input.uploadId === uploadId
        )
      ) {
        return true;
      }
    }
    return false;
  }

  async delete(id) {
    await this.writeChains.get(id)?.catch(() => {});
    await rm(this.fileFor(id), { force: true });
    this.tasks.delete(id);
  }

  async save(task) {
    const snapshot = clone(task);
    const filePath = this.fileFor(task.id);
    const previous = this.writeChains.get(task.id) ?? Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(() => writeJsonAtomic(filePath, snapshot));
    this.writeChains.set(task.id, next);
    try {
      await next;
    } finally {
      if (this.writeChains.get(task.id) === next) {
        this.writeChains.delete(task.id);
      }
    }
  }

  fileFor(id) {
    return path.join(this.tasksDir, `${id}.json`);
  }
}

async function resolveDirectory(directory, label, root = null) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) {
    throw new ServiceError(
      'ABSOLUTE_PATH_REQUIRED',
      `${label} must be an absolute path.`
    );
  }
  const resolved = await realpath(directory).catch(() => null);
  if (!resolved) {
    throw new ServiceError('DIRECTORY_NOT_FOUND', `${label} does not exist.`);
  }
  const directoryStat = await stat(resolved);
  if (!directoryStat.isDirectory()) {
    throw new ServiceError('NOT_A_DIRECTORY', `${label} is not a directory.`);
  }
  if (root && !isWithin(root, resolved)) {
    throw new ServiceError(
      'PATH_OUTSIDE_ROOT',
      `${label} is outside the configured output root.`
    );
  }
  return resolved;
}

async function ensureRealDirectory(directory, label) {
  const resolved = await realpath(directory);
  const directoryStat = await stat(resolved);
  if (!directoryStat.isDirectory()) {
    throw new ServiceError('NOT_A_DIRECTORY', `${label} is not a directory.`);
  }
}

async function resolveTaskInput(inputPath, roots, inputKind) {
  if (typeof inputPath !== 'string' || !path.isAbsolute(inputPath)) {
    throw new ServiceError(
      'ABSOLUTE_PATH_REQUIRED',
      'Input paths must be absolute.'
    );
  }
  const resolved = await resolveExistingFile(inputPath, roots, 'input file');
  const extension = path.extname(resolved).toLowerCase();
  const mediaType = MEDIA_TYPES[extension];
  if (!mediaType) {
    throw new ServiceError(
      'UNSUPPORTED_INPUT_TYPE',
      'Input file type is not supported.'
    );
  }
  if (inputKind !== 'mixed' && mediaType.kind !== inputKind) {
    throw new ServiceError(
      inputKind === 'image' ? 'IMAGE_REQUIRED' : 'PDF_REQUIRED',
      inputKind === 'image'
        ? 'This operation requires a JPEG, PNG, or WebP image.'
        : 'This operation requires a PDF.'
    );
  }
  const inputStat = await stat(resolved);
  if (!inputStat.isFile() || inputStat.size === 0) {
    throw new ServiceError('INVALID_INPUT', 'Input file is empty or invalid.');
  }
  const handle = await open(resolved, 'r');
  try {
    const signature = Buffer.alloc(extension === '.pdf' ? 1024 : 12);
    await handle.read(signature, 0, signature.length, 0);
    if (!hasMediaSignature(extension, signature)) {
      throw new ServiceError(
        'INVALID_INPUT_SIGNATURE',
        `Input file does not have a valid ${mediaType.mimeType} signature.`
      );
    }
  } finally {
    await handle.close();
  }
  return {
    path: resolved,
    size: inputStat.size,
    modifiedAt: inputStat.mtimeMs,
    kind: mediaType.kind,
    mimeType: mediaType.mimeType,
    extension,
  };
}

async function resolveExistingFile(
  filePath,
  roots,
  label,
  runtime = {
    platform: process.platform,
    realpath,
    lstat,
  }
) {
  const resolveRealPath = runtime.realpath ?? realpath;
  const readLinkStat = runtime.lstat ?? lstat;
  const platform = runtime.platform ?? process.platform;
  const requested = path.resolve(filePath);
  const resolved = await resolveRealPath(requested).catch(() => null);
  if (!resolved) {
    throw new ServiceError('FILE_NOT_FOUND', `${label} does not exist.`, 404);
  }
  const fileStat = await stat(resolved);
  if (!fileStat.isFile()) {
    throw new ServiceError('NOT_A_FILE', `${label} is not a file.`);
  }
  let allowed = roots.some((root) => isWithin(root, resolved));
  let canonicalPath = resolved;
  if (!allowed && platform === 'win32') {
    const [parentRealPath, requestedStat] = await Promise.all([
      resolveRealPath(path.dirname(requested)).catch(() => null),
      readLinkStat(requested).catch(() => null),
    ]);
    for (const root of roots) {
      const currentRoot =
        (await resolveRealPath(root).catch(() => null)) ?? root;
      const lexicalMatch = isWithin(root, requested);
      if (
        (lexicalMatch &&
          parentRealPath &&
          isWithin(currentRoot, parentRealPath) &&
          requestedStat &&
          !requestedStat.isSymbolicLink()) ||
        isWithin(currentRoot, resolved)
      ) {
        // Windows can redirect an individual file (for example through EFS or
        // packaged-app virtualization) even when its parent directory keeps
        // the normal path. Keep using the root-aligned path for sandbox ACLs.
        allowed = true;
        canonicalPath = lexicalMatch ? requested : resolved;
        break;
      }
    }
  }
  if (!allowed) {
    throw new ServiceError(
      'PATH_OUTSIDE_ROOT',
      `${label} is outside the configured input roots.`,
      403
    );
  }
  return canonicalPath;
}

function isWithin(root, target) {
  const relative = path.relative(root, target);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== '..' &&
      !path.isAbsolute(relative))
  );
}

function comparablePath(filePath) {
  const normalized = path.normalize(filePath);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function deriveOutputName(
  inputPath,
  suffix = '-output',
  outputExtension = '.pdf'
) {
  const inputExtension = path.extname(inputPath);
  const stem = path.basename(inputPath, inputExtension);
  return `${stem}${suffix}${outputExtension}`;
}

function normalizeOutputName(name, outputExtension = '.pdf') {
  if (typeof name !== 'string') {
    throw new ServiceError(
      'INVALID_OUTPUT_NAME',
      'Output name must be a string.'
    );
  }
  const trimmed = name.trim();
  if (
    !trimmed ||
    trimmed !== name ||
    path.basename(trimmed) !== trimmed ||
    WINDOWS_INVALID_FILENAME_CHARACTERS.test(trimmed) ||
    trimmed.endsWith('.') ||
    trimmed.endsWith(' ') ||
    RESERVED_WINDOWS_NAMES.has(trimmed.split('.')[0].toLowerCase()) ||
    Buffer.byteLength(trimmed, 'utf8') > 240 ||
    path.extname(trimmed).toLowerCase() !== outputExtension.toLowerCase()
  ) {
    throw new ServiceError(
      'INVALID_OUTPUT_NAME',
      `Output name must be a safe ${outputExtension} file name without directories.`
    );
  }
  return trimmed;
}

async function uniqueOutputPath(directory, name) {
  const extension = path.extname(name);
  const stem = path.basename(name, extension);
  for (let index = 0; index < 10_000; index += 1) {
    const candidateName = index === 0 ? name : `${stem} (${index})${extension}`;
    const candidate = path.join(directory, candidateName);
    try {
      await lstat(candidate);
    } catch (error) {
      if (error?.code === 'ENOENT') return candidate;
      throw error;
    }
  }
  throw new ServiceError(
    'OUTPUT_NAME_EXHAUSTED',
    'Could not find an unused output file name.',
    409
  );
}

async function prepareSubmissionWorkflow({
  engineManager,
  inputs,
  outputPath,
  outputDirectory,
  options,
  signal,
  onProgress,
}) {
  const workDirectory = await mkdtemp(
    path.join(outputDirectory, '.lft-submission-')
  );
  try {
    const normalizedPdfs = [];
    const imageReports = [];
    const pdfReports = [];
    let pdfCount = 0;
    let imageCount = 0;
    let normalizedPdfPageCount = 0;
    const reportProgress = async (percent, stage, message) => {
      await onProgress?.({
        percent: Math.max(0, Math.min(99, Math.round(percent))),
        stage,
        message,
      });
    };

    const normalizeRasterPage = async ({
      inputPath,
      reportName,
      outputPath,
      sourceType,
    }) => {
      const imageResult = await engineManager.runOperation('image.to-pdf-a4', {
        inputs: [inputPath],
        outputPath,
        options: {
          deskew: options.deskew,
          threshold: 0.5,
          crop: options.crop,
          perspective: options.perspective,
          removeShadow: options.removeShadow,
          dpi: options.dpi,
          pageWidthMm: options.pageWidthMm,
          pageHeightMm: options.pageHeightMm,
          marginMm: options.marginMm,
        },
        signal,
      });
      imageReports.push({
        name: reportName,
        sourceType,
        ...parseEngineJson(imageResult.stdout),
      });
    };

    for (let index = 0; index < inputs.length; index += 1) {
      await reportProgress(
        5 + (62 * index) / Math.max(1, inputs.length),
        'input',
        `正在处理输入 ${index + 1}/${inputs.length}：${inputs[index].originalName}`
      );
      const inputRecord = inputs[index];
      const inputPath = inputRecord.path;
      const extension = path.extname(inputPath).toLowerCase();
      const mediaType = MEDIA_TYPES[extension];
      if (mediaType?.kind === 'pdf') {
        pdfCount += 1;
        if (options.normalizePdf) {
          const sourcePageCountResult = await engineManager.runOperation(
            'pdf.page-count',
            {
              inputs: [inputPath],
              signal,
            }
          );
          const sourcePageCount = Number.parseInt(
            sourcePageCountResult.stdout,
            10
          );
          if (!Number.isSafeInteger(sourcePageCount) || sourcePageCount < 1) {
            throw new ServiceError(
              'INVALID_ENGINE_REPORT',
              'PDF page count returned an invalid report.',
              500
            );
          }
          if (sourcePageCount > MAX_PDF_INSPECT_PAGES) {
            if (inputs.length > 1) {
              throw new ServiceError(
                'STRUCTURED_PDF_MERGE_UNSAFE',
                `PDF exceeds the ${MAX_PDF_INSPECT_PAGES}-page inspection limit, so its document-level structures cannot be verified for a safe merge. Submit it alone.`,
                400
              );
            }
            normalizedPdfs.push(inputPath);
            pdfReports.push({
              name: inputRecord.originalName,
              action: 'preserved-structure',
              pageCount: sourcePageCount,
              digitalPageCount: 0,
              textCharCount: 0,
              annotationCount: 0,
              attachmentCount: 0,
              outlineCount: 0,
              hasAcroForm: false,
              hasStructureTree: false,
              preserveReasons: ['page-limit'],
              renderedPageCount: 0,
              warnings: [
                {
                  code: 'PDF_PAGE_LIMIT_PRESERVED',
                  message: `PDF 超过 ${MAX_PDF_INSPECT_PAGES} 页，未自动重建，已保留原内容。`,
                },
              ],
            });
            continue;
          }

          const inspectionResult = await engineManager.runOperation(
            'pdf.inspect-text',
            {
              inputs: [inputPath],
              signal,
            }
          );
          const inspection = parseEngineJson(inspectionResult.stdout);
          const pageCount = Number(inspection.pageCount);
          const digitalPageCount = Number(inspection.digitalPageCount);
          const textCharCount = Number(inspection.textCharCount);
          const annotationCount = Number(inspection.annotationCount);
          const attachmentCount = Number(inspection.attachmentCount);
          const outlineCount = Number(inspection.outlineCount);
          if (
            !Number.isSafeInteger(pageCount) ||
            pageCount < 1 ||
            pageCount !== sourcePageCount ||
            !Number.isSafeInteger(digitalPageCount) ||
            digitalPageCount < 0 ||
            !Number.isSafeInteger(textCharCount) ||
            textCharCount < 0 ||
            !Number.isSafeInteger(annotationCount) ||
            annotationCount < 0 ||
            !Number.isSafeInteger(attachmentCount) ||
            attachmentCount < 0 ||
            !Number.isSafeInteger(outlineCount) ||
            outlineCount < 0 ||
            typeof inspection.hasAcroForm !== 'boolean' ||
            typeof inspection.hasStructureTree !== 'boolean' ||
            !Array.isArray(inspection.preserveReasons) ||
            !['preserve', 'scanned'].includes(inspection.kind)
          ) {
            throw new ServiceError(
              'INVALID_ENGINE_REPORT',
              'PDF text inspection returned an invalid report.',
              500
            );
          }

          if (inspection.kind === 'preserve') {
            const hasText = inspection.preserveReasons.includes('text');
            const unsafeMergeReasons = [
              'form',
              'attachments',
              'outlines',
              'structure-tree',
            ].filter((reason) => inspection.preserveReasons.includes(reason));
            if (unsafeMergeReasons.length > 0 && inputs.length > 1) {
              throw new ServiceError(
                'STRUCTURED_PDF_MERGE_UNSAFE',
                `PDF contains document-level structures that cannot be safely merged (${unsafeMergeReasons.join(
                  ', '
                )}). Submit it alone or remove those structures first.`,
                400
              );
            }
            normalizedPdfs.push(inputPath);
            pdfReports.push({
              name: inputRecord.originalName,
              action: hasText ? 'preserved-text' : 'preserved-structure',
              pageCount,
              digitalPageCount,
              textCharCount,
              annotationCount,
              attachmentCount,
              outlineCount,
              hasAcroForm: inspection.hasAcroForm,
              hasStructureTree: inspection.hasStructureTree,
              preserveReasons: inspection.preserveReasons,
              renderedPageCount: 0,
              warnings: [
                {
                  code: hasText
                    ? 'DIGITAL_PDF_PRESERVED'
                    : 'STRUCTURED_PDF_PRESERVED',
                  message: hasText
                    ? '检测到可提取文字，为避免丢失文字层、表单或结构，整份 PDF 保持原内容。'
                    : '检测到表单、批注、附件、书签或结构树，为避免丢失交互或结构信息，整份 PDF 保持原内容。',
                },
              ],
            });
            continue;
          }

          if (imageReports.length + pageCount > MAX_SUBMISSION_RASTER_PAGES) {
            normalizedPdfs.push(inputPath);
            pdfReports.push({
              name: inputRecord.originalName,
              action: 'preserved-structure',
              pageCount,
              digitalPageCount,
              textCharCount,
              annotationCount,
              attachmentCount,
              outlineCount,
              hasAcroForm: inspection.hasAcroForm,
              hasStructureTree: inspection.hasStructureTree,
              preserveReasons: ['raster-page-limit'],
              renderedPageCount: 0,
              warnings: [
                {
                  code: 'PDF_RASTER_LIMIT_PRESERVED',
                  message: `本次任务已达到 ${MAX_SUBMISSION_RASTER_PAGES} 个栅格页上限，该 PDF 未自动重建，已保留原内容。`,
                },
              ],
            });
            continue;
          }

          const renderedZip = path.join(
            workDirectory,
            `pdf-render-${index + 1}.zip`
          );
          const renderResult = await engineManager.runOperation(
            'pdf.render-pages',
            {
              inputs: [inputPath],
              outputPath: renderedZip,
              options: { dpi: options.dpi },
              signal,
            }
          );
          const renderReport = parseEngineJson(renderResult.stdout);
          if (
            Number(renderReport.pageCount) !== pageCount ||
            renderReport.dpi !== options.dpi
          ) {
            throw new ServiceError(
              'INVALID_ENGINE_REPORT',
              'PDF page renderer returned an invalid report.',
              500
            );
          }

          const archive = await JSZip.loadAsync(await readFile(renderedZip));
          const pageEntries = Object.keys(archive.files)
            .filter((entry) => /^page-\d{4}\.png$/.test(entry))
            .sort();
          if (pageEntries.length !== pageCount) {
            throw new ServiceError(
              'INVALID_WORKFLOW_OUTPUT',
              'Rendered PDF page archive does not match the inspected page count.',
              500
            );
          }

          for (
            let pageIndex = 0;
            pageIndex < pageEntries.length;
            pageIndex += 1
          ) {
            const entry = archive.file(pageEntries[pageIndex]);
            if (!entry) {
              throw new ServiceError(
                'INVALID_WORKFLOW_OUTPUT',
                'Rendered PDF page archive contains an unreadable entry.',
                500
              );
            }
            const pageImage = path.join(
              workDirectory,
              `pdf-${index + 1}-page-${pageIndex + 1}.png`
            );
            await writeFile(pageImage, await entry.async('nodebuffer'), {
              flag: 'wx',
            });
            const imagePdf = path.join(
              workDirectory,
              `pdf-${index + 1}-page-${pageIndex + 1}.pdf`
            );
            await normalizeRasterPage({
              inputPath: pageImage,
              reportName: `${inputRecord.originalName} · 第 ${pageIndex + 1} 页`,
              outputPath: imagePdf,
              sourceType: 'pdf-page',
            });
            normalizedPdfs.push(imagePdf);
          }
          normalizedPdfPageCount += pageCount;
          pdfReports.push({
            name: inputRecord.originalName,
            action: 'normalized-scan',
            pageCount,
            digitalPageCount,
            textCharCount,
            renderedPageCount: pageCount,
            warnings: [],
          });
          continue;
        }
        normalizedPdfs.push(inputPath);
        continue;
      }
      if (mediaType?.kind !== 'image') {
        throw new ServiceError(
          'UNSUPPORTED_INPUT_TYPE',
          `Submission input is unsupported: ${path.basename(inputPath)}`
        );
      }

      imageCount += 1;
      const imagePdf = path.join(workDirectory, `image-${index + 1}.pdf`);
      await normalizeRasterPage({
        inputPath,
        reportName: inputRecord.originalName,
        outputPath: imagePdf,
        sourceType: 'image',
      });
      normalizedPdfs.push(imagePdf);
    }

    await reportProgress(68, 'merge', '正在合并整理后的 PDF。');
    const mergedPdf = path.join(workDirectory, 'merged.pdf');
    if (normalizedPdfs.length === 1) {
      await copyFile(normalizedPdfs[0], mergedPdf);
    } else {
      await engineManager.runOperation('pdf.merge', {
        inputs: normalizedPdfs,
        outputPath: mergedPdf,
        signal,
      });
    }

    let processedPdf = mergedPdf;
    let ocrReport = null;
    if (options.ocr) {
      await reportProgress(78, 'ocr', '正在执行中英文 OCR。');
      const ocrPdf = path.join(workDirectory, 'ocr.pdf');
      const ocrResult = await engineManager.runOperation('pdf.ocr', {
        inputs: [processedPdf],
        outputPath: ocrPdf,
        options: {
          language: 'chi_sim+eng',
          mode: 'skip',
          deskew: false,
          optimize: 1,
        },
        signal,
      });
      ocrReport = truncateText(ocrResult.stdout, 16_000);
      processedPdf = ocrPdf;
    }

    await reportProgress(86, 'metadata', '正在清理文档元数据。');
    const cleanPdf = path.join(workDirectory, 'clean.pdf');
    await engineManager.runOperation('pdf.remove-metadata', {
      inputs: [processedPdf],
      outputPath: cleanPdf,
      signal,
    });

    let finalPdf = cleanPdf;
    const targetInitialBytes = (await stat(cleanPdf)).size;
    const targetCompressionMethods = [];
    const targetWarnings = [];
    let targetCompressionAttempted = false;

    if (options.targetBytes > 0 && targetInitialBytes > options.targetBytes) {
      targetCompressionAttempted = true;
      await reportProgress(90, 'target-size', '正在执行不丢文字层的体积优化。');
      const qpdfOptimized = path.join(workDirectory, 'target-qpdf.pdf');
      try {
        await engineManager.runOperation('pdf.optimize', {
          inputs: [cleanPdf],
          outputPath: qpdfOptimized,
          signal,
        });
        if ((await stat(qpdfOptimized)).size < (await stat(finalPdf)).size) {
          finalPdf = qpdfOptimized;
          targetCompressionMethods.push('qpdf');
        }
      } catch (error) {
        if (signal?.aborted || error?.code === 'CANCELLED') throw error;
        targetWarnings.push({
          code: 'TARGET_OPTIMIZATION_FAILED',
          message: `qpdf 目标体积优化失败：${
            error instanceof Error ? error.message : String(error)
          }`,
        });
      }

      if (
        (await stat(finalPdf)).size > options.targetBytes &&
        engineManager.hasEngine('pdfcpu')
      ) {
        const pdfcpuOptimized = path.join(workDirectory, 'target-pdfcpu.pdf');
        try {
          await engineManager.runOperation('pdf.compact', {
            inputs: [finalPdf],
            outputPath: pdfcpuOptimized,
            signal,
          });
          if (
            (await stat(pdfcpuOptimized)).size < (await stat(finalPdf)).size
          ) {
            finalPdf = pdfcpuOptimized;
            targetCompressionMethods.push('pdfcpu');
          }
        } catch (error) {
          if (signal?.aborted || error?.code === 'CANCELLED') throw error;
          targetWarnings.push({
            code: 'TARGET_OPTIMIZATION_FAILED',
            message: `pdfcpu 目标体积优化失败：${
              error instanceof Error ? error.message : String(error)
            }`,
          });
        }
      }
    }

    await reportProgress(94, 'validate', '正在验证 PDF 并读取页数。');
    const validation = engineManager.hasEngine('pdfcpu')
      ? await engineManager.runOperation('pdf.validate', {
          inputs: [finalPdf],
          signal,
        })
      : await engineManager.runOperation('pdf.check', {
          inputs: [finalPdf],
          signal,
        });
    const pageCountResult = await engineManager.runOperation('pdf.page-count', {
      inputs: [finalPdf],
      signal,
    });
    const pageCount = Number.parseInt(pageCountResult.stdout, 10);
    if (!Number.isSafeInteger(pageCount) || pageCount < 1) {
      throw new ServiceError(
        'INVALID_WORKFLOW_OUTPUT',
        'Submission workflow could not determine the final page count.',
        500
      );
    }

    await reportProgress(98, 'write', '正在写入最终 PDF。');
    await copyFile(finalPdf, outputPath);
    const outputStat = await stat(outputPath);
    const targetMet =
      options.targetBytes === 0 || outputStat.size <= options.targetBytes;
    if (!targetMet) {
      targetWarnings.push({
        code: 'TARGET_NOT_MET',
        message:
          '不栅格化、保留文字层的 pdf 优化仍未达到目标；如需继续缩小，请使用“PDF 压缩到指定大小”并接受文字层丢失。',
      });
    }
    const report = {
      schemaVersion: 1,
      workflow: 'submission.prepare',
      inputCount: inputs.length,
      pdfInputCount: pdfCount,
      imageInputCount: imageCount,
      pageCount,
      outputBytes: outputStat.size,
      paper: describePaper(options.pageWidthMm, options.pageHeightMm),
      paperWidthMm: options.pageWidthMm,
      paperHeightMm: options.pageHeightMm,
      dpi: options.dpi,
      marginMm: options.marginMm,
      deskewEnabled: options.deskew,
      cropEnabled: options.crop,
      perspectiveEnabled: options.perspective,
      shadowRemovalEnabled: options.removeShadow,
      pdfNormalizationEnabled: options.normalizePdf,
      ocrEnabled: options.ocr,
      metadataRemoved: true,
      targetBytes: options.targetBytes,
      targetMet,
      targetCompressionAttempted,
      targetCompressionMethods,
      targetInitialBytes,
      targetReason:
        options.targetBytes === 0
          ? 'disabled'
          : targetMet
            ? targetCompressionMethods.length > 0
              ? 'text-preserving-optimization'
              : 'already-met'
            : 'requires-lossy-rasterization',
      warnings: targetWarnings,
      rasterPageCount: imageReports.length,
      normalizedPdfPageCount,
      pdfNormalizedCount: pdfReports.filter(
        (pdf) => pdf.action === 'normalized-scan'
      ).length,
      pdfPreservedCount: pdfReports.filter((pdf) =>
        ['preserved-text', 'preserved-structure'].includes(pdf.action)
      ).length,
      cropAppliedCount: imageReports.filter((image) => image.cropApplied)
        .length,
      perspectiveAppliedCount: imageReports.filter(
        (image) => image.perspectiveApplied
      ).length,
      shadowRemovedCount: imageReports.filter((image) => image.shadowRemoved)
        .length,
      validation: truncateText(validation.stdout, 16_000),
      ocrReport,
      pdfs: pdfReports,
      images: imageReports,
    };
    return {
      engine: 'workflow',
      stdout: JSON.stringify(report),
      stderr: '',
      warningExit: false,
    };
  } finally {
    await rm(workDirectory, { recursive: true, force: true }).catch(() => {});
  }
}

function describePaper(width, height) {
  const near = (left, right) => Math.abs(left - right) < 0.2;
  if (
    (near(width, 210) && near(height, 297)) ||
    (near(width, 297) && near(height, 210))
  ) {
    return width > height ? 'A4 横向' : 'A4';
  }
  if (
    (near(width, 215.9) && near(height, 279.4)) ||
    (near(width, 279.4) && near(height, 215.9))
  ) {
    return width > height ? 'Letter 横向' : 'Letter';
  }
  return `${Number(width.toFixed(2))} × ${Number(height.toFixed(2))} mm`;
}

function parseEngineJson(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new ServiceError(
      'INVALID_ENGINE_REPORT',
      'Native engine returned an invalid workflow report.',
      500
    );
  }
}

async function packageSplitPages(prefixPath, directory, options) {
  const splitFiles = await findSplitOutputs(prefixPath, directory);
  try {
    if (splitFiles.length !== options.pages.length) {
      throw new ServiceError(
        'INVALID_ENGINE_OUTPUT',
        'Native extractor produced an unexpected number of pages.',
        500
      );
    }

    const zip = new JSZip();
    // ponytail: selected page PDFs are held in memory while zipping; switch to
    // a streaming archiver if real files approach the process memory ceiling.
    for (let index = 0; index < splitFiles.length; index += 1) {
      await validatePdfOutput(splitFiles[index]);
      zip.file(
        `${options.baseName}_page_${options.pages[index]}.pdf`,
        await readFile(splitFiles[index])
      );
    }
    const archive = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });
    await writeFile(prefixPath, archive, { mode: 0o600 });
  } finally {
    await cleanupSplitOutputs(prefixPath, directory).catch(() => {});
  }
}

async function packageBookmarkSplit({
  engineManager,
  inputPath,
  archivePath,
  directory,
  options,
  signal,
}) {
  const outlines = await engineManager.runOperation('pdf.outlines', {
    inputs: [inputPath],
    signal,
  });
  let parsed;
  try {
    parsed = JSON.parse(outlines.stdout);
  } catch {
    throw new ServiceError(
      'INVALID_OUTLINES',
      'Native engine returned invalid bookmark JSON.',
      500
    );
  }

  const splitPages = [];
  collectBookmarkSplitPages(
    parsed.outlines,
    options.level,
    options.pageCount,
    splitPages
  );
  const sorted = [...new Set(splitPages)].sort((a, b) => a - b);
  if (sorted.length === 0) {
    throw new ServiceError(
      'NO_BOOKMARKS',
      'No bookmarks were found at the selected level.',
      409
    );
  }

  const groups = [];
  for (let index = 0; index < sorted.length; index += 1) {
    const start = index === 0 ? 0 : sorted[index];
    const end =
      index < sorted.length - 1 ? sorted[index + 1] - 1 : options.pageCount - 1;
    groups.push(
      Array.from({ length: end - start + 1 }, (_, offset) => start + offset + 1)
    );
  }
  if (groups.some((group) => group.length === 0)) {
    throw new ServiceError(
      'INVALID_BOOKMARKS',
      'Bookmark destinations produced an empty split group.',
      409
    );
  }

  await packageGroupedSplit({
    engineManager,
    inputPath,
    archivePath,
    directory,
    options: {
      pageCount: options.pageCount,
      groups,
      fileNames: groups.map((_, index) => `split-${index + 1}.pdf`),
    },
    signal,
  });
  return {
    stdout: '',
    stderr: outlines.stderr,
    warningExit: false,
  };
}

function collectBookmarkSplitPages(outlines, level, pageCount, result) {
  const stack = [{ nodes: outlines, depth: 1 }];
  while (stack.length > 0) {
    const { nodes, depth } = stack.pop();
    if (!Array.isArray(nodes)) continue;
    for (const outline of nodes) {
      if (!outline || typeof outline !== 'object') continue;
      const destination = outline.destpageposfrom1;
      if (
        (level === 'all' || depth === level) &&
        Number.isSafeInteger(destination)
      ) {
        if (destination > pageCount) {
          throw new ServiceError(
            'INVALID_BOOKMARKS',
            'Bookmark destinations exceed the PDF page count.',
            409
          );
        }
        if (destination > 1) result.push(destination - 1);
      }
      if (Array.isArray(outline.kids)) {
        stack.push({ nodes: outline.kids, depth: depth + 1 });
      }
    }
  }
}

async function packageGroupedSplit({
  engineManager,
  inputPath,
  archivePath,
  directory,
  options,
  signal,
}) {
  const zip = new JSZip();
  const temporaryFiles = [];
  const warnings = [];
  try {
    for (let index = 0; index < options.groups.length; index += 1) {
      const temporary = path.join(
        directory,
        `.local-file-toolbox-group-${randomUUID()}.tmp.pdf`
      );
      temporaryFiles.push(temporary);
      const run = await engineManager.runOperation('pdf.organize-pages', {
        inputs: [inputPath],
        outputPath: temporary,
        options: {
          pageCount: options.pageCount,
          pages: options.groups[index],
        },
        signal,
      });
      await validatePdfOutput(temporary);
      await verifyPdfOutput(engineManager, temporary, signal);
      zip.file(options.fileNames[index], await readFile(temporary));
      if (run.stderr) warnings.push(truncateText(run.stderr, 4_000));
    }
    const archive = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });
    await writeFile(archivePath, archive, { mode: 0o600 });
    return {
      stdout: '',
      stderr: warnings.join('\n'),
      warningExit: false,
    };
  } finally {
    await Promise.all(
      temporaryFiles.map((filePath) =>
        rm(filePath, { force: true }).catch(() => {})
      )
    );
  }
}

async function cleanupSplitOutputs(prefixPath, directory) {
  const splitFiles = await findSplitOutputs(prefixPath, directory);
  await Promise.all(
    splitFiles.map((filePath) => rm(filePath, { force: true }).catch(() => {}))
  );
}

async function findSplitOutputs(prefixPath, directory) {
  const prefix = `${path.basename(prefixPath, '.pdf')}-`;
  const entries = await readdir(directory, { withFileTypes: true });
  return entries
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.startsWith(prefix) &&
        entry.name.endsWith('.pdf')
    )
    .map((entry) => ({
      name: entry.name,
      sequence: Number(entry.name.slice(prefix.length, -4)),
      path: path.join(directory, entry.name),
    }))
    .filter(
      (entry) => Number.isSafeInteger(entry.sequence) && entry.sequence > 0
    )
    .sort((a, b) => a.sequence - b.sequence)
    .map((entry) => entry.path);
}

async function commitOutputAtomically(temporaryPath, directory, name) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const finalPath = await uniqueOutputPath(directory, name);
    try {
      // A same-directory hard link creates the destination atomically and fails
      // instead of replacing a file that raced into place.
      await link(temporaryPath, finalPath);
      await rm(temporaryPath, { force: true }).catch(() => {});
      return finalPath;
    } catch (error) {
      if (error?.code === 'EEXIST') continue;
      if (error?.code === 'EPERM' || error?.code === 'ENOTSUP') {
        throw new ServiceError(
          'ATOMIC_OUTPUT_UNSUPPORTED',
          'The output volume does not support atomic no-overwrite commits.',
          409
        );
      }
      throw error;
    }
  }
  throw new ServiceError(
    'OUTPUT_EXISTS',
    'Output file repeatedly appeared before atomic commit.',
    409
  );
}

async function validatePdfOutput(outputPath) {
  const outputStat = await stat(outputPath);
  if (!outputStat.isFile() || outputStat.size === 0) {
    throw new ServiceError(
      'INVALID_ENGINE_OUTPUT',
      'Native engine did not produce a non-empty PDF.',
      500
    );
  }
  const handle = await open(outputPath, 'r');
  try {
    const signature = Buffer.alloc(5);
    await handle.read(signature, 0, signature.length, 0);
    if (signature.toString('ascii') !== '%PDF-') {
      throw new ServiceError(
        'INVALID_ENGINE_OUTPUT',
        'Native engine output is not a PDF.',
        500
      );
    }
  } finally {
    await handle.close();
  }
  return outputStat;
}

async function validateImageOutput(outputPath) {
  const outputStat = await stat(outputPath);
  if (!outputStat.isFile() || outputStat.size === 0) {
    throw new ServiceError(
      'INVALID_ENGINE_OUTPUT',
      'Native engine did not produce a non-empty image.',
      500
    );
  }
  const extension = path.extname(outputPath).toLowerCase();
  const handle = await open(outputPath, 'r');
  try {
    const signature = Buffer.alloc(12);
    await handle.read(signature, 0, signature.length, 0);
    if (!hasMediaSignature(extension, signature)) {
      throw new ServiceError(
        'INVALID_ENGINE_OUTPUT',
        'Native engine output is not a valid image.',
        500
      );
    }
  } finally {
    await handle.close();
  }
  return outputStat;
}

async function validateZipOutput(outputPath) {
  const outputStat = await stat(outputPath);
  if (!outputStat.isFile() || outputStat.size === 0) {
    throw new ServiceError(
      'INVALID_ENGINE_OUTPUT',
      'Native engine did not produce a non-empty ZIP.',
      500
    );
  }
  const handle = await open(outputPath, 'r');
  try {
    const signature = Buffer.alloc(4);
    await handle.read(signature, 0, signature.length, 0);
    const isZip =
      signature[0] === 0x50 &&
      signature[1] === 0x4b &&
      ((signature[2] === 0x03 && signature[3] === 0x04) ||
        (signature[2] === 0x05 && signature[3] === 0x06));
    if (!isZip) {
      throw new ServiceError(
        'INVALID_ENGINE_OUTPUT',
        'Native engine output is not a ZIP archive.',
        500
      );
    }
  } finally {
    await handle.close();
  }
  return outputStat;
}

function hasMediaSignature(extension, signature) {
  if (extension === '.pdf') {
    return signature.subarray(0, 1024).indexOf(PDF_HEADER) !== -1;
  }
  if (extension === '.jpg' || extension === '.jpeg') {
    return (
      signature.length >= 3 &&
      signature[0] === 0xff &&
      signature[1] === 0xd8 &&
      signature[2] === 0xff
    );
  }
  if (extension === '.png') {
    return (
      signature.length >= 8 &&
      signature[0] === 0x89 &&
      signature[1] === 0x50 &&
      signature[2] === 0x4e &&
      signature[3] === 0x47 &&
      signature[4] === 0x0d &&
      signature[5] === 0x0a &&
      signature[6] === 0x1a &&
      signature[7] === 0x0a
    );
  }
  if (extension === '.webp') {
    return (
      signature.subarray(0, 4).toString('ascii') === 'RIFF' &&
      signature.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

async function verifyPdfOutput(engineManager, outputPath, signal) {
  if (engineManager.hasEngine('pdfcpu')) {
    await engineManager.runOperation('pdf.validate', {
      inputs: [outputPath],
      signal,
    });
    return;
  }
  if (engineManager.hasEngine('qpdf')) {
    await engineManager.runOperation('pdf.check', {
      inputs: [outputPath],
      signal,
    });
  }
}

async function receiveManagedUpload(
  request,
  requestedName,
  uploadRoot,
  maxBytes
) {
  const contentType = String(request.headers['content-type'] ?? '')
    .toLowerCase()
    .split(';', 1)[0]
    .trim();
  if (!CONTENT_TYPE_ALIASES.has(contentType)) {
    throw new ServiceError(
      'UNSUPPORTED_UPLOAD_TYPE',
      'Upload Content-Type must identify a supported PDF or image.',
      415
    );
  }
  const fileName = normalizeUploadName(requestedName ?? 'document.pdf');
  const extension = path.extname(fileName).toLowerCase();
  const mediaType = MEDIA_TYPES[extension];
  const declaredMimeType = CONTENT_TYPE_ALIASES.get(contentType);
  if (declaredMimeType && declaredMimeType !== mediaType.mimeType) {
    throw new ServiceError(
      'UPLOAD_TYPE_MISMATCH',
      'Upload file extension and Content-Type do not match.',
      415
    );
  }
  const contentLength = Number(request.headers['content-length'] ?? 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new ServiceError(
      'UPLOAD_TOO_LARGE',
      `Upload exceeds ${maxBytes} bytes.`,
      413
    );
  }

  const uploadId = randomUUID();
  const finalPath = path.join(uploadRoot, `${uploadId}${extension}`);
  const temporaryPath = path.join(
    uploadRoot,
    `.upload-${uploadId}-${randomUUID()}.tmp${extension}`
  );
  const hash = createHash('sha256');
  let size = 0;
  let handle;

  try {
    handle = await open(temporaryPath, 'wx', 0o600);
    for await (const chunk of request) {
      size += chunk.length;
      if (size > maxBytes) {
        throw new ServiceError(
          'UPLOAD_TOO_LARGE',
          `Upload exceeds ${maxBytes} bytes.`,
          413
        );
      }
      hash.update(chunk);
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesWritten } = await handle.write(
          chunk,
          offset,
          chunk.length - offset
        );
        if (bytesWritten === 0) {
          throw new ServiceError(
            'UPLOAD_WRITE_FAILED',
            'Failed to write uploaded file.',
            500
          );
        }
        offset += bytesWritten;
      }
    }
    await handle.sync();
    await handle.close();
    handle = null;
    await commitTemporaryFile(temporaryPath, finalPath);
    const metadataPath = path.join(uploadRoot, `${uploadId}.meta.json`);
    await writeFile(
      metadataPath,
      `${JSON.stringify({
        name: fileName,
        kind: mediaType.kind,
        mimeType: mediaType.mimeType,
        extension,
      })}\n`,
      { mode: 0o600 }
    );
    const input = await resolveTaskInput(
      finalPath,
      [uploadRoot],
      mediaType.kind
    );
    return {
      uploadId,
      name: fileName,
      kind: mediaType.kind,
      mimeType: mediaType.mimeType,
      extension,
      size: input.size,
      sha256: hash.digest('hex'),
      createdAt: new Date().toISOString(),
    };
  } catch (error) {
    await handle?.close().catch(() => {});
    await rm(temporaryPath, { force: true }).catch(() => {});
    await rm(finalPath, { force: true }).catch(() => {});
    await rm(path.join(uploadRoot, `${uploadId}.meta.json`), {
      force: true,
    }).catch(() => {});
    throw error;
  }
}

function normalizeUploadName(name) {
  if (typeof name !== 'string') {
    throw new ServiceError(
      'INVALID_UPLOAD_NAME',
      'Upload name must be a string.'
    );
  }
  const trimmed = name.trim();
  const extension = path.extname(trimmed).toLowerCase();
  if (
    !trimmed ||
    trimmed !== name ||
    path.basename(trimmed) !== trimmed ||
    WINDOWS_INVALID_FILENAME_CHARACTERS.test(trimmed) ||
    trimmed.endsWith('.') ||
    trimmed.endsWith(' ') ||
    RESERVED_WINDOWS_NAMES.has(trimmed.split('.')[0].toLowerCase()) ||
    Buffer.byteLength(trimmed, 'utf8') > 240 ||
    !MEDIA_TYPES[extension]
  ) {
    throw new ServiceError(
      'INVALID_UPLOAD_NAME',
      'Upload name must be a safe .pdf, .jpg, .jpeg, .png, or .webp file name.'
    );
  }
  return trimmed;
}

function authenticate(request, token) {
  const header = request.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    throw new ServiceError('UNAUTHORIZED', 'A bearer token is required.', 401);
  }
  const supplied = Buffer.from(header.slice('Bearer '.length));
  const expected = Buffer.from(token);
  if (
    supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected)
  ) {
    throw new ServiceError('UNAUTHORIZED', 'Bearer token is invalid.', 401);
  }
}

async function readJsonBody(request) {
  const contentType = String(request.headers['content-type'] ?? '')
    .toLowerCase()
    .split(';', 1)[0]
    .trim();
  if (contentType !== 'application/json') {
    throw new ServiceError(
      'JSON_CONTENT_TYPE_REQUIRED',
      'Content-Type must be application/json.'
    );
  }
  const contentLength = Number(request.headers['content-length'] ?? 0);
  if (Number.isFinite(contentLength) && contentLength > BODY_LIMIT) {
    throw new ServiceError('BODY_TOO_LARGE', 'Request body is too large.', 413);
  }

  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > BODY_LIMIT) {
      throw new ServiceError(
        'BODY_TOO_LARGE',
        'Request body is too large.',
        413
      );
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ServiceError('INVALID_JSON', 'Request body is not valid JSON.');
  }
}

function sendJson(response, status, body) {
  const payload = Buffer.from(JSON.stringify(body));
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Content-Length', String(payload.length));
  response.writeHead(status);
  response.end(payload);
}

function setSecurityHeaders(response) {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
}

function contentDisposition(filename) {
  const fallback = filename
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function truncateText(value, limit) {
  if (typeof value !== 'string') return '';
  return value.length > limit ? `${value.slice(0, limit)}\n[truncated]` : value;
}

function throwIfCancelled(signal) {
  if (signal?.aborted) {
    throw new ServiceError('CANCELLED', 'Task was cancelled.', 409);
  }
}

function normalizeTaskError(error) {
  if (error instanceof ServiceError) return error;
  if (error instanceof EngineError) {
    return new ServiceError(error.code, error.message, 500, error.details);
  }
  return new ServiceError(
    'NATIVE_TASK_FAILED',
    error instanceof Error ? error.message : String(error),
    500
  );
}

function normalizeError(error) {
  if (error instanceof ServiceError) return error;
  if (error instanceof EngineError) {
    const status = error.code === 'ENGINE_UNAVAILABLE' ? 503 : 500;
    return new ServiceError(error.code, error.message, status, error.details);
  }
  return new ServiceError(
    'INTERNAL_ERROR',
    'Native engine service encountered an unexpected error.',
    500
  );
}

function publicTask(task) {
  return clone({
    ...task,
    request: {
      ...task.request,
      inputs: task.request.inputs.map((input) => ({
        path: input.path,
        size: input.size,
        modifiedAt: input.modifiedAt,
      })),
    },
    result:
      task.result?.type === 'file'
        ? {
            ...task.result,
            file: {
              name: task.result.file.name,
              size: task.result.file.size,
              sha256: task.result.file.sha256,
              mimeType: task.result.file.mimeType,
            },
          }
        : task.result,
  });
}

async function writeJsonAtomic(filePath, value) {
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600,
  });
  try {
    await commitTemporaryFile(temporary, filePath);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

async function commitTemporaryFile(temporary, destination) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await rename(temporary, destination);
      return;
    } catch (error) {
      if (error?.code === 'EXDEV') {
        await copyFile(temporary, destination);
        return;
      }
      if (
        attempt === 0 &&
        (error?.code === 'EEXIST' || error?.code === 'EPERM')
      ) {
        await rm(destination, { force: true });
        continue;
      }
      throw error;
    }
  }
}

function clone(value) {
  return structuredClone(value);
}

function isTaskId(value) {
  if (typeof value !== 'string' || value.length !== 36) return false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if ([8, 13, 18, 23].includes(index)) {
      if (character !== '-') return false;
    } else if (!/[0-9a-f]/i.test(character)) {
      return false;
    }
  }
  return true;
}

export {
  isWithin,
  isTaskId,
  normalizeOutputName,
  resolveExistingFile,
  resolveTaskInput,
};
