import { mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createEngineService } from './service.mjs';

const HELP = `Local file toolbox native engine service

Usage:
  node native-service/cli.mjs --input-root <dir> --output-root <dir> [options]

Options:
  --input-root <dir>     Directory allowed for input PDFs (repeatable)
  --output-root <dir>    Directory allowed for output files
  --state-dir <dir>      Persistent task state directory
  --session-file <file>  File containing the current random session token
  --origin <url>         Allowed browser origin (repeatable)
  --port <number>        Loopback port; defaults to a random free port
  --qpdf <file>          Trusted qpdf executable override
  --pdfcpu <file>        Trusted pdfcpu executable override
  --ocrmypdf <file>      Trusted OCRmyPDF Python executable override
  --tesseract <file>     Trusted Tesseract executable override
  --help                 Show this help
`;

function printHelp() {
  process.stdout.write(HELP);
}

function parseCli() {
  return parseArgs({
    allowPositionals: false,
    strict: true,
    options: {
      'input-root': { type: 'string', multiple: true },
      'output-root': { type: 'string' },
      'state-dir': { type: 'string' },
      'session-file': { type: 'string' },
      origin: { type: 'string', multiple: true },
      port: { type: 'string' },
      qpdf: { type: 'string' },
      pdfcpu: { type: 'string' },
      ocrmypdf: { type: 'string' },
      tesseract: { type: 'string' },
      help: { type: 'boolean' },
    },
  }).values;
}

async function main() {
  const options = parseCli();
  if (options.help) {
    printHelp();
    return;
  }
  if (!options['input-root']?.length || !options['output-root']) {
    printHelp();
    process.exitCode = 2;
    return;
  }

  const stateDir = path.resolve(
    options['state-dir'] ??
      path.join(os.homedir(), '.local-file-toolbox', 'native-state')
  );
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const sessionFile = path.resolve(
    options['session-file'] ?? path.join(stateDir, 'session.json')
  );
  const port = options.port === undefined ? 0 : Number(options.port);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error('--port must be an integer from 0 to 65535.');
  }

  const origins =
    options.origin ??
    ['5173', '4173'].flatMap((port) => [
      `http://127.0.0.1:${port}`,
      `http://localhost:${port}`,
    ]);
  const engineOverrides = {};
  if (options.qpdf) engineOverrides.qpdf = path.resolve(options.qpdf);
  if (options.pdfcpu) engineOverrides.pdfcpu = path.resolve(options.pdfcpu);
  if (options.ocrmypdf)
    engineOverrides.ocrmypdf = path.resolve(options.ocrmypdf);
  if (options.tesseract)
    engineOverrides.tesseract = path.resolve(options.tesseract);

  const service = await createEngineService({
    inputRoots: options['input-root'].map((root) => path.resolve(root)),
    outputRoot: path.resolve(options['output-root']),
    stateDir,
    allowedOrigins: origins,
    engineOverrides,
    port,
  });
  const baseUrl = await service.start();
  await mkdir(path.dirname(sessionFile), { recursive: true, mode: 0o700 });
  await writeFile(
    sessionFile,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        baseUrl,
        token: service.token,
        pid: process.pid,
        createdAt: new Date().toISOString(),
      },
      null,
      2
    )}\n`,
    { mode: 0o600 }
  );

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await service.close();
    await rm(sessionFile, { force: true });
  };

  process.once('SIGINT', () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.once('SIGTERM', () => {
    void shutdown().finally(() => process.exit(0));
  });

  const capabilities = service.engineManager.capabilities();
  process.stderr.write(
    `Native engines: ${capabilities.engines
      .map(
        (engine) =>
          `${engine.name} ${engine.version} ${
            engine.available ? 'ready' : 'unavailable'
          }`
      )
      .join(', ')}\n`
  );
  process.stdout.write(
    `NATIVE_ENGINE_READY ${JSON.stringify({
      baseUrl,
      sessionFile,
      pid: process.pid,
    })}\n`
  );

  await new Promise((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
  await shutdown();
}

main().catch((error) => {
  process.stderr.write(
    `native-service: ${error instanceof Error ? error.message : String(error)}\n`
  );
  process.exitCode = 1;
});
