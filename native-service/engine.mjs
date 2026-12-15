import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MANIFEST = path.join(MODULE_DIR, 'engines.json');
const DEFAULT_ENGINE_ROOT = path.join(MODULE_DIR, 'engines');
const DEFAULT_SANDBOX_LAUNCHER = path.join(
  MODULE_DIR,
  'sandbox',
  'bin',
  'AppContainerLauncher.exe'
);
const OUTPUT_LIMIT = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_PAGE_OUTPUT_PIXELS = 100_000_000;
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

export const OPERATIONS = Object.freeze({
  'pdf.check': {
    engine: 'qpdf',
    output: false,
    minInputs: 1,
    maxInputs: 1,
    buildArgs: ({ inputs }) => ['--check', inputs[0]],
  },
  'pdf.outlines': {
    engine: 'qpdf',
    output: false,
    minInputs: 1,
    maxInputs: 1,
    buildArgs: ({ inputs }) => ['--json', '--json-key=outlines', inputs[0]],
  },
  'pdf.page-count': {
    engine: 'qpdf',
    output: false,
    minInputs: 1,
    maxInputs: 1,
    buildArgs: ({ inputs }) => ['--show-npages', inputs[0]],
  },
  'pdf.optimize': {
    engine: 'qpdf',
    output: true,
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-optimized',
    buildArgs: ({ inputs, outputPath }) => [
      '--object-streams=generate',
      '--compress-streams=y',
      '--recompress-flate',
      '--compression-level=9',
      inputs[0],
      outputPath,
    ],
  },
  'pdf.repair': {
    engine: 'qpdf',
    output: true,
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-repaired',
    buildArgs: ({ inputs, outputPath }) => [inputs[0], outputPath],
  },
  'pdf.linearize': {
    engine: 'qpdf',
    output: true,
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-linearized',
    buildArgs: ({ inputs, outputPath }) => [
      '--linearize',
      inputs[0],
      outputPath,
    ],
  },
  'pdf.rotate': {
    engine: 'qpdf',
    output: true,
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-rotated',
    validateOptions: normalizeRotateOptions,
    buildArgs: ({ inputs, outputPath, options }) => [
      ...rotationArguments(options.rotations),
      inputs[0],
      outputPath,
    ],
  },
  'pdf.delete-pages': {
    engine: 'qpdf',
    output: true,
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-pages-removed',
    validateOptions: normalizeDeletePagesOptions,
    buildArgs: ({ inputs, outputPath, options }) => [
      '--empty',
      '--pages',
      inputs[0],
      numericRange(keptPages(options)),
      '--',
      outputPath,
    ],
  },
  'pdf.extract-pages': {
    engine: 'qpdf',
    output: true,
    outputKind: 'zip',
    outputExtension: '.zip',
    outputMimeType: 'application/zip',
    splitPages: true,
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-extracted-pages',
    validateOptions: normalizeExtractPagesOptions,
    buildArgs: ({ inputs, outputPath, options }) => [
      inputs[0],
      '--pages',
      inputs[0],
      numericRange(options.pages),
      '--',
      '--split-pages=1',
      outputPath,
    ],
  },
  'pdf.organize-pages': {
    engine: 'qpdf',
    output: true,
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-organized',
    validateOptions: normalizeOrganizePagesOptions,
    buildArgs: ({ inputs, outputPath, options }) => [
      '--empty',
      '--pages',
      inputs[0],
      numericRange(options.pages),
      '--',
      outputPath,
    ],
  },
  'pdf.split-groups': {
    engine: 'qpdf',
    output: true,
    outputKind: 'zip',
    outputExtension: '.zip',
    outputMimeType: 'application/zip',
    groupedSplit: true,
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-split-pages',
    validateOptions: normalizeSplitGroupsOptions,
  },
  'pdf.split-bookmarks': {
    engine: 'qpdf',
    output: true,
    outputKind: 'zip',
    outputExtension: '.zip',
    outputMimeType: 'application/zip',
    bookmarkSplit: true,
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-split-by-bookmarks',
    validateOptions: normalizeBookmarkSplitOptions,
  },
  'pdf.merge': {
    engine: 'qpdf',
    output: true,
    minInputs: 2,
    maxInputs: 1000,
    defaultSuffix: '-merged',
    buildArgs: ({ inputs, outputPath }) => {
      const pages = inputs.flatMap((input) => [input, '1-z']);
      return ['--empty', '--pages', ...pages, '--', outputPath];
    },
  },
  'pdf.validate': {
    engine: 'pdfcpu',
    output: false,
    minInputs: 1,
    maxInputs: 1,
    buildArgs: ({ inputs }) => ['validate', inputs[0]],
  },
  'pdf.compact': {
    engine: 'pdfcpu',
    output: true,
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-compact',
    buildArgs: ({ inputs, outputPath }) => ['optimize', inputs[0], outputPath],
  },
  'pdf.remove-metadata': {
    engine: 'pikepdf',
    output: true,
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-metadata-removed',
    buildArgs: ({ inputs, outputPath }) => [inputs[0], outputPath],
  },
  'pdf.ocr': {
    engine: 'ocrmypdf',
    output: true,
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-ocr',
    validateOptions: normalizeOcrOptions,
    buildArgs: ({ inputs, outputPath, options }) => [
      '--language',
      options.language,
      '--mode',
      options.mode,
      '--optimize',
      String(options.optimize),
      ...(options.deskew ? ['--deskew'] : []),
      inputs[0],
      outputPath,
    ],
  },
  'pdf.inspect-text': {
    engine: 'ocrmypdf',
    output: false,
    minInputs: 1,
    maxInputs: 1,
    buildArgs: ({ inputs }) => [
      'pdf-page',
      '--mode',
      'inspect-text',
      inputs[0],
    ],
  },
  'pdf.render-pages': {
    engine: 'ocrmypdf',
    output: true,
    outputKind: 'zip',
    outputExtension: '.zip',
    outputMimeType: 'application/zip',
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-rendered-pages',
    validateOptions: normalizePdfRenderOptions,
    buildArgs: ({ inputs, outputPath, options }) => [
      'pdf-page',
      '--mode',
      'render-pages',
      '--dpi',
      String(options.dpi),
      inputs[0],
      outputPath,
    ],
  },
  'image.resize-jpeg': {
    engine: 'libvips',
    inputKind: 'image',
    output: true,
    outputKind: 'image',
    outputExtension: '.jpg',
    outputMimeType: 'image/jpeg',
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-compressed',
    validateOptions: normalizeImageResizeOptions,
    buildArgs: ({ inputs, outputPath, options }) =>
      imageThumbnailArgs(
        inputs[0],
        `${outputPath}[Q=${options.quality},strip,background=255,optimize-coding]`,
        options.maxEdge
      ),
  },
  'image.resize-webp': {
    engine: 'libvips',
    inputKind: 'image',
    output: true,
    outputKind: 'image',
    outputExtension: '.webp',
    outputMimeType: 'image/webp',
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-compressed',
    validateOptions: normalizeImageResizeOptions,
    buildArgs: ({ inputs, outputPath, options }) =>
      imageThumbnailArgs(
        inputs[0],
        `${outputPath}[Q=${options.quality},strip]`,
        options.maxEdge
      ),
  },
  'image.deskew-jpeg': {
    engine: 'opencv',
    inputKind: 'image',
    output: true,
    outputKind: 'image',
    outputExtension: '.jpg',
    outputMimeType: 'image/jpeg',
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-deskewed',
    validateOptions: normalizeDeskewOptions,
    buildArgs: ({ inputs, outputPath, options }) => [
      '--threshold',
      String(options.threshold),
      '--max-edge',
      String(options.maxEdge),
      '--quality',
      String(options.quality),
      inputs[0],
      outputPath,
    ],
  },
  'image.deskew-png': {
    engine: 'opencv',
    inputKind: 'image',
    output: true,
    outputKind: 'image',
    outputExtension: '.png',
    outputMimeType: 'image/png',
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-deskewed',
    validateOptions: normalizeDeskewOptions,
    buildArgs: ({ inputs, outputPath, options }) => [
      '--threshold',
      String(options.threshold),
      '--max-edge',
      String(options.maxEdge),
      '--quality',
      String(options.quality),
      inputs[0],
      outputPath,
    ],
  },
  'image.deskew-webp': {
    engine: 'opencv',
    inputKind: 'image',
    output: true,
    outputKind: 'image',
    outputExtension: '.webp',
    outputMimeType: 'image/webp',
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-deskewed',
    validateOptions: normalizeDeskewOptions,
    buildArgs: ({ inputs, outputPath, options }) => [
      '--threshold',
      String(options.threshold),
      '--max-edge',
      String(options.maxEdge),
      '--quality',
      String(options.quality),
      inputs[0],
      outputPath,
    ],
  },
  'image.to-pdf-a4': {
    engine: 'opencv',
    inputKind: 'image',
    output: true,
    outputKind: 'pdf',
    outputExtension: '.pdf',
    outputMimeType: 'application/pdf',
    minInputs: 1,
    maxInputs: 1,
    defaultSuffix: '-a4',
    validateOptions: normalizeA4PdfOptions,
    buildArgs: ({ inputs, outputPath, options }) => [
      '--mode',
      'to-pdf-a4',
      '--threshold',
      String(options.threshold),
      ...(options.crop ? ['--crop'] : []),
      ...(options.perspective ? ['--perspective'] : []),
      ...(options.removeShadow ? ['--remove-shadow'] : []),
      '--dpi',
      String(options.dpi),
      '--page-width-mm',
      String(options.pageWidthMm),
      '--page-height-mm',
      String(options.pageHeightMm),
      '--margin-mm',
      String(options.marginMm),
      inputs[0],
      outputPath,
    ],
  },
  'submission.prepare': {
    engine: 'workflow',
    requiredEngines: ['opencv', 'qpdf', 'pikepdf'],
    inputKind: 'mixed',
    output: true,
    outputKind: 'pdf',
    outputExtension: '.pdf',
    outputMimeType: 'application/pdf',
    minInputs: 1,
    maxInputs: 100,
    defaultSuffix: '-submission',
    validateOptions: normalizeSubmissionOptions,
    workflow: 'submission.prepare',
  },
});

export class EngineError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
    this.details = details;
  }
}

export async function hashFile(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

export function operationCatalog() {
  return Object.entries(OPERATIONS).map(([id, definition]) => ({
    id,
    engine: definition.engine,
    inputKind: definition.inputKind ?? 'pdf',
    output: definition.output,
    outputKind: definition.output ? (definition.outputKind ?? 'pdf') : null,
    outputExtension: definition.output
      ? (definition.outputExtension ?? '.pdf')
      : null,
    minInputs: definition.minInputs,
    maxInputs: definition.maxInputs,
  }));
}

export class EngineManager {
  constructor({
    manifestPath = DEFAULT_MANIFEST,
    engineRoot = DEFAULT_ENGINE_ROOT,
    platform = `${process.platform}-${process.arch}`,
    overrides = {},
    timeoutMs = DEFAULT_TIMEOUT_MS,
    networkSandbox = process.platform === 'win32',
    sandboxLauncherPath = DEFAULT_SANDBOX_LAUNCHER,
    sandboxReadRoots = [],
    sandboxWriteRoots = [],
    sandboxWorkDir,
  } = {}) {
    this.manifestPath = manifestPath;
    this.engineRoot = engineRoot;
    this.platform = platform;
    this.overrides = overrides;
    this.timeoutMs = timeoutMs;
    this.networkSandbox = networkSandbox;
    this.sandboxLauncherPath = sandboxLauncherPath;
    this.sandboxReadRoots = sandboxReadRoots;
    this.sandboxWriteRoots = sandboxWriteRoots;
    this.sandboxWorkDir = sandboxWorkDir;
    this.sandboxLauncherSha256 = null;
    this.manifest = null;
    this.runtime = new Map();
    this.initialized = false;
  }

  async initialize() {
    if (this.initialized) return;
    this.manifest = JSON.parse(await readFile(this.manifestPath, 'utf8'));
    if (this.manifest.schemaVersion !== 1 || !this.manifest.engines) {
      throw new EngineError(
        'INVALID_MANIFEST',
        'Native engine manifest is invalid.'
      );
    }
    if (this.networkSandbox) {
      if (process.platform !== 'win32') {
        throw new EngineError(
          'NETWORK_SANDBOX_UNAVAILABLE',
          'The AppContainer network sandbox is only available on Windows.'
        );
      }
      if (!this.sandboxWorkDir) {
        throw new EngineError(
          'NETWORK_SANDBOX_UNAVAILABLE',
          'The AppContainer working directory is not configured.'
        );
      }
      try {
        await stat(this.sandboxLauncherPath);
        this.sandboxLauncherSha256 = await hashFile(this.sandboxLauncherPath);
      } catch (error) {
        throw new EngineError(
          'NETWORK_SANDBOX_UNAVAILABLE',
          `The AppContainer launcher is unavailable. Run npm run desktop:runtime. ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
    }

    const entries = Object.entries(this.manifest.engines);
    if (
      this.networkSandbox &&
      entries.some(([, spec]) => (spec.networkAccess ?? 'none') !== 'none')
    ) {
      throw new EngineError(
        'INVALID_NETWORK_PERMISSION',
        'All native engines must declare networkAccess=none under the AppContainer sandbox.'
      );
    }
    const runtimes = [];
    for (const [name, spec] of entries) {
      runtimes.push(await this.prepareEngine(name, spec));
    }
    for (const runtime of runtimes) {
      this.runtime.set(runtime.name, runtime);
    }
    this.runtime.set('workflow', {
      name: 'workflow',
      version: '1.0.0',
      license: 'AGPL-3.0-only',
      source: 'local-file-toolbox',
      available: true,
      error: null,
      managed: true,
      sha256: null,
      networkAccess: 'none',
      command: null,
      prefixArgs: [],
      offlineArgs: [],
      versionArgs: [],
      environment: {},
    });
    for (const [name, spec] of entries) {
      const runtime = this.runtime.get(name);
      const dependencies = Array.isArray(spec.dependencies)
        ? spec.dependencies
        : [];
      const unavailable = dependencies.filter(
        (dependency) => !this.runtime.get(dependency)?.available
      );
      if (runtime.available && unavailable.length > 0) {
        runtime.available = false;
        runtime.error = `${name} requires unavailable engines: ${unavailable.join(
          ', '
        )}.`;
      }
    }
    this.initialized = true;
  }

  async prepareEngine(name, spec) {
    const base = {
      name,
      version: spec.version,
      license: spec.license,
      source: spec.source,
      available: false,
      error: null,
      managed: false,
      command: null,
      prefixArgs: resolvePrefixArgs(spec.prefixArgs ?? []),
      offlineArgs: spec.offlineArgs ?? [],
      versionArgs: spec.versionArgs ?? ['--version'],
      sha256: null,
      networkAccess: spec.networkAccess ?? 'none',
      environment: resolveRuntimeEnvironment(
        spec.environment,
        this.engineRoot,
        this.platform
      ),
    };

    const override = this.overrides[name];
    const platformEntry = spec.platforms?.[this.platform];

    if (!override && !platformEntry) {
      return {
        ...base,
        error: `No managed ${name} build is declared for ${this.platform}.`,
      };
    }

    let command;
    let prefixArgs = base.prefixArgs;
    let expectedSha256 = null;
    if (override) {
      if (typeof override === 'string') {
        command = override;
      } else {
        command = override.command;
        prefixArgs = override.args ?? [];
        expectedSha256 = override.executableSha256 ?? null;
      }
    } else {
      command = path.join(
        this.engineRoot,
        this.platform,
        name,
        platformEntry.executable
      );
      expectedSha256 = platformEntry.executableSha256;
    }

    if (!command) {
      return { ...base, error: `No executable is configured for ${name}.` };
    }

    try {
      await stat(command);
      const actualSha256 = await hashFile(command);
      if (!override && !isSha256(expectedSha256)) {
        return {
          ...base,
          command,
          prefixArgs,
          sha256: actualSha256,
          error: `${name} has no valid managed SHA-256 in engines.json.`,
        };
      }
      if (expectedSha256 && actualSha256 !== expectedSha256) {
        return {
          ...base,
          command,
          prefixArgs,
          sha256: actualSha256,
          error: `${name} executable SHA-256 does not match engines.json.`,
        };
      }

      const runtime = {
        ...base,
        managed: !override,
        command,
        prefixArgs,
        sha256: actualSha256,
      };
      const versionResult = await this.runPrepared(
        runtime,
        runtime.versionArgs,
        {
          timeoutMs: 5000,
        }
      );
      const versionText = `${versionResult.stdout}\n${versionResult.stderr}`;
      if (versionResult.exitCode !== 0 || !versionText.includes(spec.version)) {
        const diagnostic = (
          versionResult.stderr ||
          versionResult.stdout ||
          'no process output'
        )
          .replace(/\s+/g, ' ')
          .slice(0, 500);
        return {
          ...runtime,
          error: `${name} reported an unexpected version. ${diagnostic}`,
        };
      }
      return { ...runtime, available: true };
    } catch (error) {
      const diagnostic = (
        error?.details?.stderr ||
        error?.details?.stdout ||
        ''
      )
        .replace(/\s+/g, ' ')
        .slice(0, 500);
      return {
        ...base,
        command,
        prefixArgs,
        error: `${
          error instanceof Error ? error.message : String(error)
        }${diagnostic ? ` ${diagnostic}` : ''}`,
      };
    }
  }

  getEngine(name) {
    const runtime = this.runtime.get(name);
    if (!runtime?.available) {
      throw new EngineError(
        'ENGINE_UNAVAILABLE',
        runtime?.error ?? `Native engine ${name} is unavailable.`,
        { engine: name }
      );
    }
    return runtime;
  }

  hasEngine(name) {
    return this.runtime.get(name)?.available === true;
  }

  capabilities() {
    const engines = [...this.runtime.values()].map((runtime) => ({
      name: runtime.name,
      version: runtime.version,
      license: runtime.license,
      source: runtime.source,
      available: runtime.available,
      managed: runtime.managed,
      sha256: runtime.sha256,
      networkAccess: runtime.networkAccess,
      error: runtime.error,
    }));
    const operations = operationCatalog()
      .filter((operation) => {
        if (!this.runtime.get(operation.engine)?.available) return false;
        const requiredEngines = OPERATIONS[operation.id].requiredEngines ?? [];
        return requiredEngines.every((engine) => this.hasEngine(engine));
      })
      .map((operation) => ({
        ...operation,
        defaultSuffix: OPERATIONS[operation.id].defaultSuffix ?? null,
        networkAccess:
          this.runtime.get(operation.engine)?.networkAccess ?? 'none',
      }));
    return {
      schemaVersion: this.manifest?.schemaVersion ?? 1,
      platform: this.platform,
      networkSandbox: {
        enabled: Boolean(this.networkSandbox && this.sandboxLauncherSha256),
        mechanism: this.networkSandbox
          ? 'windows-appcontainer-no-capabilities'
          : 'disabled',
        launcherSha256: this.sandboxLauncherSha256,
      },
      engines,
      operations,
    };
  }

  async runOperation(
    operationId,
    { inputs, outputPath, options, signal, timeoutMs }
  ) {
    const definition = OPERATIONS[operationId];
    if (!definition) {
      throw new EngineError(
        'UNKNOWN_OPERATION',
        `Unknown native operation: ${operationId}.`
      );
    }
    if (
      inputs.length < definition.minInputs ||
      inputs.length > definition.maxInputs
    ) {
      throw new EngineError(
        'INVALID_INPUT_COUNT',
        `${operationId} expects ${definition.minInputs}-${definition.maxInputs} inputs.`
      );
    }
    if (definition.output && !outputPath) {
      throw new EngineError(
        'OUTPUT_REQUIRED',
        `${operationId} requires an output path.`
      );
    }

    const runtime = this.getEngine(definition.engine);
    const normalizedOptions = definition.validateOptions
      ? definition.validateOptions(options ?? {})
      : {};
    const args = definition.buildArgs({
      inputs,
      outputPath,
      options: normalizedOptions,
    });
    return this.runPrepared(runtime, args, {
      signal,
      timeoutMs: timeoutMs ?? this.timeoutMs,
      allowWarningExit: definition.engine === 'qpdf',
      environment: runtime.environment,
    });
  }

  async runPrepared(
    runtime,
    args,
    {
      signal,
      timeoutMs = DEFAULT_TIMEOUT_MS,
      allowWarningExit = false,
      environment = {},
    } = {}
  ) {
    if (!runtime.command) {
      throw new EngineError(
        'ENGINE_UNAVAILABLE',
        `${runtime.name} has no executable.`
      );
    }
    if (signal?.aborted) {
      throw new EngineError('CANCELLED', 'Task was cancelled.');
    }

    const fullArgs = [...runtime.prefixArgs, ...runtime.offlineArgs, ...args];
    let command = runtime.command;
    let commandArgs = fullArgs;
    let childEnvironment = environment;
    if (this.networkSandbox) {
      command = this.sandboxLauncherPath;
      commandArgs = [
        '--profile',
        'LocalFileToolbox.Native',
        '--work-dir',
        this.sandboxWorkDir,
        ...uniqueRoots([
          this.engineRoot,
          path.join(MODULE_DIR, 'workers'),
          ...this.sandboxReadRoots,
        ]).flatMap((root) => ['--read-root', root]),
        ...uniqueRoots([
          this.sandboxWorkDir,
          ...this.sandboxWriteRoots,
        ]).flatMap((root) => ['--write-root', root]),
        '--',
        runtime.command,
        ...fullArgs,
      ];
      childEnvironment = {
        ...environment,
        TEMP: this.sandboxWorkDir,
        TMP: this.sandboxWorkDir,
        HOME: this.sandboxWorkDir,
        USERPROFILE: this.sandboxWorkDir,
        TMPDIR: this.sandboxWorkDir,
        LFT_SANDBOX_TEMP: this.sandboxWorkDir,
        PYTHONDONTWRITEBYTECODE: '1',
      };
    }
    const result = await runProcess(command, commandArgs, {
      signal,
      timeoutMs,
      environment: childEnvironment,
    });
    const successfulExit =
      result.exitCode === 0 || (allowWarningExit && result.exitCode === 3);
    if (!successfulExit) {
      throw new EngineError(
        'ENGINE_EXIT',
        `${runtime.name} exited with code ${result.exitCode}.`,
        {
          engine: runtime.name,
          exitCode: result.exitCode,
          stderr: result.stderr,
          stdout: result.stdout,
        }
      );
    }
    return {
      ...result,
      engine: runtime.name,
      warningExit: result.exitCode === 3,
    };
  }
}

function uniqueRoots(roots) {
  const seen = new Set();
  return roots
    .filter((root) => typeof root === 'string' && root.length > 0)
    .map((root) => path.resolve(root))
    .filter((root) => {
      const key = root.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function runProcess(command, args, { signal, timeoutMs, environment = {} }) {
  return new Promise((resolve, reject) => {
    let child;
    let settled = false;
    let timedOut = false;
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;

    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      callback(value);
    };
    const append = (current, chunk, bytes) => {
      if (bytes >= OUTPUT_LIMIT) return current;
      const remaining = OUTPUT_LIMIT - bytes;
      return (
        current + chunk.toString('utf8', 0, Math.min(chunk.length, remaining))
      );
    };
    const abort = () => {
      if (child && child.exitCode === null) terminateProcessTree(child);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      abort();
    }, timeoutMs);

    try {
      child = spawn(command, args, {
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: safeChildEnvironment(environment),
      });
    } catch (error) {
      finish(reject, error);
      return;
    }

    signal?.addEventListener('abort', abort, { once: true });

    child.stdout.on('data', (chunk) => {
      stdout = append(stdout, chunk, stdoutBytes);
      stdoutBytes += chunk.length;
    });
    child.stderr.on('data', (chunk) => {
      stderr = append(stderr, chunk, stderrBytes);
      stderrBytes += chunk.length;
    });
    child.once('error', (error) => finish(reject, error));
    child.once('close', (exitCode, exitSignal) => {
      if (signal?.aborted) {
        finish(
          reject,
          new EngineError('CANCELLED', 'Native engine process was cancelled.')
        );
        return;
      }
      if (timedOut) {
        finish(
          reject,
          new EngineError(
            'ENGINE_TIMEOUT',
            `Native engine exceeded ${timeoutMs} ms.`
          )
        );
        return;
      }
      finish(resolve, {
        exitCode: exitCode ?? 1,
        signal: exitSignal,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        outputTruncated:
          stdoutBytes > OUTPUT_LIMIT || stderrBytes > OUTPUT_LIMIT,
      });
    });
  });
}

function safeChildEnvironment(additional = {}) {
  const env = {};
  const keys = [
    'PATH',
    'Path',
    'SystemRoot',
    'WINDIR',
    'LOCALAPPDATA',
    'APPDATA',
    'ALLUSERSPROFILE',
    'PUBLIC',
    'ProgramData',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'CommonProgramFiles',
    'CommonProgramFiles(x86)',
    'USERNAME',
    'USERDOMAIN',
    'USERPROFILE',
    'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE',
    'PROCESSOR_IDENTIFIER',
    'OS',
    'TEMP',
    'TMP',
    'HOME',
    'LANG',
    'LC_ALL',
  ];
  for (const key of keys) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  for (const [key, value] of Object.entries(additional)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== 'string') {
      continue;
    }
    env[key] = value;
  }
  if (env.PATH !== undefined) delete env.Path;
  return env;
}

function terminateProcessTree(child) {
  if (!child.pid) {
    child.kill();
    return;
  }
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      shell: false,
      windowsHide: true,
      stdio: 'ignore',
    });
    killer.once('error', () => {
      try {
        child.kill();
      } catch {
        // The process may already have exited.
      }
    });
    killer.unref();
    return;
  }

  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    try {
      child.kill();
    } catch {
      // The process may already have exited.
    }
  }
  const escalation = setTimeout(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // The process group may already have exited.
    }
  }, 2000);
  escalation.unref();
}

function resolveRuntimeEnvironment(environment, engineRoot, platform) {
  const runtimeRoot = path.join(engineRoot, platform);
  const inheritedPath = process.env.PATH ?? process.env.Path ?? '';
  const resolved = {};
  for (const [key, value] of Object.entries(environment ?? {})) {
    if (Array.isArray(value)) {
      resolved[key] = value
        .map((part) => resolveEnvironmentPart(part, runtimeRoot, inheritedPath))
        .filter(Boolean)
        .join(path.delimiter);
    } else if (typeof value === 'string') {
      resolved[key] = resolveEnvironmentPart(value, runtimeRoot, inheritedPath);
    }
  }
  return resolved;
}

function resolveEnvironmentPart(value, runtimeRoot, inheritedPath) {
  if (typeof value !== 'string') return '';
  return value
    .replaceAll('{runtimeRoot}', runtimeRoot)
    .replaceAll('{inheritedPath}', inheritedPath);
}

function isSha256(value) {
  if (typeof value !== 'string' || value.length !== 64) return false;
  for (const character of value) {
    const code = character.charCodeAt(0);
    const digit = code >= 48 && code <= 57;
    const lowerHex = code >= 97 && code <= 102;
    const upperHex = code >= 65 && code <= 70;
    if (!digit && !lowerHex && !upperHex) return false;
  }
  return true;
}

function resolvePrefixArgs(args) {
  return args.map((value) => {
    if (typeof value !== 'string') return String(value);
    if (value.startsWith('{module}/')) {
      return path.join(MODULE_DIR, value.slice('{module}/'.length));
    }
    return value;
  });
}

function normalizeRotateOptions(options) {
  if (
    !options ||
    typeof options !== 'object' ||
    !Array.isArray(options.rotations) ||
    options.rotations.length === 0 ||
    options.rotations.length > 10_000 ||
    Object.keys(options).some((key) => key !== 'rotations')
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'pdf.rotate requires a rotations array with 1-10000 entries.'
    );
  }

  const rotations = options.rotations.map((value) => {
    if (!Number.isSafeInteger(value) || value % 90 !== 0) {
      throw new EngineError(
        'INVALID_ROTATION',
        'Every rotation must be an integer multiple of 90 degrees.'
      );
    }
    return ((value % 360) + 360) % 360;
  });
  return { rotations };
}

function rotationArguments(rotations) {
  const runs = [];
  for (let index = 0; index < rotations.length; index += 1) {
    const angle = rotations[index];
    if (angle === 0) continue;
    const previous = runs.at(-1);
    if (previous && previous.angle === angle && previous.end === index) {
      previous.end = index + 1;
    } else {
      runs.push({ angle, start: index + 1, end: index + 1 });
    }
  }

  if (
    runs.length === 1 &&
    runs[0].start === 1 &&
    runs[0].end === rotations.length
  ) {
    return [`--rotate=+${runs[0].angle}`];
  }
  return runs.map(
    ({ angle, start, end }) =>
      `--rotate=+${angle}:${start === end ? start : `${start}-${end}`}`
  );
}

function normalizeDeletePagesOptions(options) {
  if (
    !options ||
    typeof options !== 'object' ||
    !Number.isSafeInteger(options.pageCount) ||
    options.pageCount < 1 ||
    options.pageCount > 10_000 ||
    !Array.isArray(options.pagesToDelete) ||
    options.pagesToDelete.length === 0 ||
    Object.keys(options).some(
      (key) => key !== 'pageCount' && key !== 'pagesToDelete'
    )
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'pdf.delete-pages requires pageCount and pagesToDelete.'
    );
  }

  const pagesToDelete = [
    ...new Set(
      options.pagesToDelete.map((page) => {
        if (
          !Number.isSafeInteger(page) ||
          page < 1 ||
          page > options.pageCount
        ) {
          throw new EngineError(
            'INVALID_PAGE',
            'Deleted page numbers must be within the PDF page count.'
          );
        }
        return page;
      })
    ),
  ].sort((a, b) => a - b);
  if (pagesToDelete.length >= options.pageCount) {
    throw new EngineError(
      'ALL_PAGES_REMOVED',
      'At least one page must remain.'
    );
  }

  return { pageCount: options.pageCount, pagesToDelete };
}

function numericRange(pages) {
  const ranges = [];
  for (const page of pages) {
    const previous = ranges.at(-1);
    if (previous && previous.end + 1 === page) {
      previous.end = page;
    } else {
      ranges.push({ start: page, end: page });
    }
  }
  return ranges
    .map(({ start, end }) => (start === end ? `${start}` : `${start}-${end}`))
    .join(',');
}

function keptPages({ pageCount, pagesToDelete }) {
  const deleted = new Set(pagesToDelete);
  return Array.from({ length: pageCount }, (_, index) => index + 1).filter(
    (page) => !deleted.has(page)
  );
}

function normalizeOrganizePagesOptions(options) {
  if (
    !options ||
    typeof options !== 'object' ||
    !Number.isSafeInteger(options.pageCount) ||
    options.pageCount < 1 ||
    options.pageCount > 10_000 ||
    !Array.isArray(options.pages) ||
    options.pages.length === 0 ||
    options.pages.length > 2_000 ||
    Object.keys(options).some((key) => key !== 'pageCount' && key !== 'pages')
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'pdf.organize-pages requires pageCount and pages.'
    );
  }

  const pages = options.pages.map((page) => {
    if (!Number.isSafeInteger(page) || page < 1 || page > options.pageCount) {
      throw new EngineError(
        'INVALID_PAGE',
        'Organized page numbers must be within the PDF page count.'
      );
    }
    return page;
  });
  return { pageCount: options.pageCount, pages };
}

function normalizeExtractPagesOptions(options) {
  if (
    !options ||
    typeof options !== 'object' ||
    !Number.isSafeInteger(options.pageCount) ||
    options.pageCount < 1 ||
    options.pageCount > 10_000 ||
    !Array.isArray(options.pages) ||
    options.pages.length === 0 ||
    options.pages.length > 2_000 ||
    typeof options.baseName !== 'string' ||
    options.baseName.length === 0 ||
    options.baseName.length > 120 ||
    options.baseName === '.' ||
    options.baseName === '..' ||
    WINDOWS_INVALID_FILENAME_CHARACTERS.test(options.baseName) ||
    Object.keys(options).some(
      (key) => key !== 'pageCount' && key !== 'pages' && key !== 'baseName'
    )
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'pdf.extract-pages requires pageCount, up to 2000 unique pages, and a safe baseName.'
    );
  }

  const pages = options.pages.map((page) => {
    if (!Number.isSafeInteger(page) || page < 1 || page > options.pageCount) {
      throw new EngineError(
        'INVALID_PAGE',
        'Extracted page numbers must be within the PDF page count.'
      );
    }
    return page;
  });
  if (new Set(pages).size !== pages.length) {
    throw new EngineError(
      'DUPLICATE_PAGE',
      'Extracted page numbers must be unique.'
    );
  }
  return {
    pageCount: options.pageCount,
    pages,
    baseName: options.baseName,
  };
}

function normalizeSplitGroupsOptions(options) {
  if (
    !options ||
    typeof options !== 'object' ||
    !Number.isSafeInteger(options.pageCount) ||
    options.pageCount < 1 ||
    options.pageCount > 10_000 ||
    !Array.isArray(options.groups) ||
    options.groups.length < 2 ||
    options.groups.length > 2_000 ||
    !Array.isArray(options.fileNames) ||
    options.fileNames.length !== options.groups.length ||
    Object.keys(options).some(
      (key) => key !== 'pageCount' && key !== 'groups' && key !== 'fileNames'
    )
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'pdf.split-groups requires pageCount, groups, and matching fileNames.'
    );
  }

  const seenPages = new Set();
  const seenNames = new Set();
  let totalPages = 0;
  const groups = options.groups.map((group) => {
    if (!Array.isArray(group) || group.length === 0) {
      throw new EngineError(
        'INVALID_GROUP',
        'Every split group must contain at least one page.'
      );
    }
    totalPages += group.length;
    if (totalPages > 2_000) {
      throw new EngineError(
        'TOO_MANY_PAGES',
        'Grouped split is limited to 2000 selected pages.'
      );
    }
    return group.map((page) => {
      if (!Number.isSafeInteger(page) || page < 1 || page > options.pageCount) {
        throw new EngineError(
          'INVALID_PAGE',
          'Split page numbers must be within the PDF page count.'
        );
      }
      if (seenPages.has(page)) {
        throw new EngineError(
          'DUPLICATE_PAGE',
          'Split groups must not contain the same source page twice.'
        );
      }
      seenPages.add(page);
      return page;
    });
  });

  const fileNames = options.fileNames.map((name) => {
    if (typeof name !== 'string') {
      throw new EngineError(
        'INVALID_FILE_NAME',
        'Split entry names must be unique, safe .pdf names.'
      );
    }
    const normalizedName = name.toLowerCase();
    if (
      name.length === 0 ||
      name.length > 240 ||
      name.endsWith('.') ||
      name.endsWith(' ') ||
      WINDOWS_INVALID_FILENAME_CHARACTERS.test(name) ||
      RESERVED_WINDOWS_NAMES.has(name.split('.')[0].toLowerCase()) ||
      !name.toLowerCase().endsWith('.pdf') ||
      seenNames.has(normalizedName)
    ) {
      throw new EngineError(
        'INVALID_FILE_NAME',
        'Split entry names must be unique, safe .pdf names.'
      );
    }
    seenNames.add(normalizedName);
    return name;
  });
  return { pageCount: options.pageCount, groups, fileNames };
}

function normalizeBookmarkSplitOptions(options) {
  if (
    !options ||
    typeof options !== 'object' ||
    !Number.isSafeInteger(options.pageCount) ||
    options.pageCount < 1 ||
    options.pageCount > 10_000 ||
    !(
      options.level === 'all' ||
      (Number.isSafeInteger(options.level) &&
        options.level >= 1 &&
        options.level <= 20)
    ) ||
    Object.keys(options).some((key) => key !== 'pageCount' && key !== 'level')
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'pdf.split-bookmarks requires pageCount and level 1-20 or all.'
    );
  }
  return { pageCount: options.pageCount, level: options.level };
}

function normalizeOcrOptions(options) {
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    Object.keys(options).some(
      (key) =>
        key !== 'language' &&
        key !== 'mode' &&
        key !== 'deskew' &&
        key !== 'optimize'
    )
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'pdf.ocr accepts only language, mode, deskew, and optimize.'
    );
  }

  const language = options.language ?? 'chi_sim+eng';
  if (!['eng', 'chi_sim', 'chi_sim+eng'].includes(language)) {
    throw new EngineError(
      'INVALID_LANGUAGE',
      'OCR language must be eng, chi_sim, or chi_sim+eng.'
    );
  }

  const mode = options.mode ?? 'skip';
  if (mode !== 'skip' && mode !== 'redo') {
    throw new EngineError('INVALID_OCR_MODE', 'OCR mode must be skip or redo.');
  }

  const deskew = options.deskew ?? false;
  if (typeof deskew !== 'boolean') {
    throw new EngineError('INVALID_OPTIONS', 'OCR deskew must be boolean.');
  }

  const optimize = options.optimize ?? 1;
  if (!Number.isSafeInteger(optimize) || optimize < 0 || optimize > 3) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'OCR optimize must be an integer from 0 to 3.'
    );
  }

  return { language, mode, deskew, optimize };
}

function normalizeImageResizeOptions(options) {
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    Object.keys(options).some((key) => key !== 'maxEdge' && key !== 'quality')
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'Image resize accepts only maxEdge and quality.'
    );
  }

  const maxEdge = options.maxEdge;
  if (!Number.isSafeInteger(maxEdge) || maxEdge < 32 || maxEdge > 20_000) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'Image maxEdge must be an integer from 32 to 20000.'
    );
  }

  const quality = options.quality ?? 80;
  if (!Number.isSafeInteger(quality) || quality < 10 || quality > 100) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'Image quality must be an integer from 10 to 100.'
    );
  }

  return { maxEdge, quality };
}

function imageThumbnailArgs(inputPath, outputTarget, maxEdge) {
  return [
    '--vips-concurrency=1',
    'thumbnail',
    inputPath,
    outputTarget,
    String(maxEdge),
    '--height',
    String(maxEdge),
    '--size',
    'down',
  ];
}

function normalizeDeskewOptions(options) {
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    Object.keys(options).some(
      (key) => key !== 'threshold' && key !== 'maxEdge' && key !== 'quality'
    )
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'Image deskew accepts only threshold, maxEdge, and quality.'
    );
  }

  const threshold = options.threshold ?? 0.5;
  if (
    typeof threshold !== 'number' ||
    !Number.isFinite(threshold) ||
    threshold < 0.1 ||
    threshold > 15
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'Image deskew threshold must be between 0.1 and 15 degrees.'
    );
  }

  const maxEdge = options.maxEdge ?? 6000;
  if (!Number.isSafeInteger(maxEdge) || maxEdge < 1000 || maxEdge > 20_000) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'Image deskew maxEdge must be an integer from 1000 to 20000.'
    );
  }

  const quality = options.quality ?? 90;
  if (!Number.isSafeInteger(quality) || quality < 10 || quality > 100) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'Image deskew quality must be an integer from 10 to 100.'
    );
  }

  return { threshold, maxEdge, quality };
}

function normalizeA4PdfOptions(options) {
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    Object.keys(options).some(
      (key) =>
        key !== 'deskew' &&
        key !== 'threshold' &&
        key !== 'dpi' &&
        key !== 'marginMm' &&
        key !== 'crop' &&
        key !== 'perspective' &&
        key !== 'removeShadow' &&
        key !== 'pageWidthMm' &&
        key !== 'pageHeightMm'
    )
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'Image page conversion accepts deskew, threshold, crop, perspective, removeShadow, dpi, pageWidthMm, pageHeightMm, and marginMm.'
    );
  }

  const deskew = options.deskew ?? true;
  if (typeof deskew !== 'boolean') {
    throw new EngineError('INVALID_OPTIONS', 'A4 deskew must be boolean.');
  }

  const crop = options.crop ?? true;
  const perspective = options.perspective ?? true;
  const removeShadow = options.removeShadow ?? true;
  if (
    typeof crop !== 'boolean' ||
    typeof perspective !== 'boolean' ||
    typeof removeShadow !== 'boolean'
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'A4 crop, perspective, and removeShadow must be boolean.'
    );
  }
  if (perspective && !crop) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'A4 perspective correction requires crop to be enabled.'
    );
  }

  const threshold = options.threshold ?? 0.5;
  if (
    deskew &&
    (typeof threshold !== 'number' ||
      !Number.isFinite(threshold) ||
      threshold < 0.1 ||
      threshold > 15)
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'A4 deskew threshold must be between 0.1 and 15 degrees.'
    );
  }

  const dpi = options.dpi ?? 200;
  if (![150, 200, 300].includes(dpi)) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'A4 dpi must be 150, 200, or 300.'
    );
  }

  const marginMm = options.marginMm ?? 10;
  if (!Number.isSafeInteger(marginMm) || marginMm < 5 || marginMm > 30) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'A4 marginMm must be an integer from 5 to 30.'
    );
  }

  const pageWidthMm = options.pageWidthMm ?? 210;
  const pageHeightMm = options.pageHeightMm ?? 297;
  if (
    typeof pageWidthMm !== 'number' ||
    typeof pageHeightMm !== 'number' ||
    !Number.isFinite(pageWidthMm) ||
    !Number.isFinite(pageHeightMm) ||
    pageWidthMm < 50 ||
    pageWidthMm > 1000 ||
    pageHeightMm < 50 ||
    pageHeightMm > 1000 ||
    marginMm * 2 >= Math.min(pageWidthMm, pageHeightMm)
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'Page width and height must be 50-1000 mm and leave room for the margins.'
    );
  }
  assertPageOutputSize(pageWidthMm, pageHeightMm, dpi);

  return {
    deskew,
    threshold: deskew ? threshold : 0,
    crop,
    perspective,
    removeShadow,
    dpi,
    pageWidthMm,
    pageHeightMm,
    marginMm,
  };
}

function normalizePdfRenderOptions(options) {
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    Object.keys(options).some((key) => key !== 'dpi')
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'PDF page rendering accepts only dpi.'
    );
  }

  const dpi = options.dpi ?? 200;
  if (![150, 200, 300].includes(dpi)) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'PDF page rendering dpi must be 150, 200, or 300.'
    );
  }
  return { dpi };
}

function normalizeSubmissionOptions(options) {
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    Object.keys(options).some(
      (key) =>
        key !== 'deskew' &&
        key !== 'ocr' &&
        key !== 'crop' &&
        key !== 'perspective' &&
        key !== 'removeShadow' &&
        key !== 'normalizePdf' &&
        key !== 'pageWidthMm' &&
        key !== 'pageHeightMm' &&
        key !== 'targetBytes' &&
        key !== 'dpi' &&
        key !== 'marginMm'
    )
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'Submission preparation accepts deskew, ocr, crop, perspective, removeShadow, normalizePdf, pageWidthMm, pageHeightMm, targetBytes, dpi, and marginMm.'
    );
  }

  const deskew = options.deskew ?? true;
  const ocr = options.ocr ?? true;
  const crop = options.crop ?? true;
  const perspective = options.perspective ?? true;
  const removeShadow = options.removeShadow ?? true;
  const normalizePdf = options.normalizePdf ?? false;
  if (
    typeof deskew !== 'boolean' ||
    typeof ocr !== 'boolean' ||
    typeof crop !== 'boolean' ||
    typeof perspective !== 'boolean' ||
    typeof removeShadow !== 'boolean' ||
    typeof normalizePdf !== 'boolean'
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'Submission deskew, ocr, crop, perspective, removeShadow, and normalizePdf must be boolean.'
    );
  }
  if (perspective && !crop) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'Submission perspective correction requires crop to be enabled.'
    );
  }

  const dpi = options.dpi ?? 200;
  if (![150, 200, 300].includes(dpi)) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'Submission dpi must be 150, 200, or 300.'
    );
  }

  const marginMm = options.marginMm ?? 10;
  if (!Number.isSafeInteger(marginMm) || marginMm < 5 || marginMm > 30) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'Submission marginMm must be an integer from 5 to 30.'
    );
  }

  const pageWidthMm = options.pageWidthMm ?? 210;
  const pageHeightMm = options.pageHeightMm ?? 297;
  if (
    typeof pageWidthMm !== 'number' ||
    typeof pageHeightMm !== 'number' ||
    !Number.isFinite(pageWidthMm) ||
    !Number.isFinite(pageHeightMm) ||
    pageWidthMm < 50 ||
    pageWidthMm > 1000 ||
    pageHeightMm < 50 ||
    pageHeightMm > 1000 ||
    marginMm * 2 >= Math.min(pageWidthMm, pageHeightMm)
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'Submission page width and height must be 50-1000 mm and leave room for the margins.'
    );
  }
  assertPageOutputSize(pageWidthMm, pageHeightMm, dpi);

  const targetBytes = options.targetBytes ?? 0;
  if (
    !Number.isSafeInteger(targetBytes) ||
    targetBytes < 0 ||
    (targetBytes > 0 && targetBytes < 100 * 1024) ||
    targetBytes > 2 * 1024 ** 3
  ) {
    throw new EngineError(
      'INVALID_OPTIONS',
      'Submission targetBytes must be 0 or an integer from 100 KiB to 2 GiB.'
    );
  }

  return {
    deskew,
    ocr,
    crop,
    perspective,
    removeShadow,
    normalizePdf,
    dpi,
    pageWidthMm,
    pageHeightMm,
    targetBytes,
    marginMm,
  };
}

function assertPageOutputSize(widthMm, heightMm, dpi) {
  const width = Math.ceil((widthMm / 25.4) * dpi);
  const height = Math.ceil((heightMm / 25.4) * dpi);
  if (width * height > MAX_PAGE_OUTPUT_PIXELS) {
    throw new EngineError(
      'INVALID_OPTIONS',
      `Page output ${width}x${height} exceeds the ${MAX_PAGE_OUTPUT_PIXELS} pixel safety limit.`
    );
  }
}
