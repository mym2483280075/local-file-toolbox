import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(SCRIPT_DIR, '..');
const SOURCE_ROOT = path.join(PROJECT_ROOT, 'native-service');
const DESKTOP_RUNTIME_ROOT = path.join(PROJECT_ROOT, 'desktop', 'runtime');
const OUTPUT_ROOT = path.join(DESKTOP_RUNTIME_ROOT, 'native-service');
const DESKTOP_PACKAGE_OUTPUT = path.join(
  PROJECT_ROOT,
  'release',
  'win-unpacked'
);
const SANDBOX_SOURCE = path.join(
  PROJECT_ROOT,
  'native-service',
  'sandbox',
  'bin',
  'AppContainerLauncher.exe'
);
const SANDBOX_OUTPUT = path.join(
  OUTPUT_ROOT,
  'sandbox',
  'bin',
  'AppContainerLauncher.exe'
);

await Promise.all([
  rm(DESKTOP_RUNTIME_ROOT, { recursive: true, force: true }),
  rm(DESKTOP_PACKAGE_OUTPUT, { recursive: true, force: true }),
]);
await mkdir(OUTPUT_ROOT, { recursive: true });

if (process.platform === 'win32') {
  const compile = spawnSync(
    'pwsh',
    [
      '-NoLogo',
      '-NoProfile',
      '-File',
      path.join(PROJECT_ROOT, 'scripts', 'build-appcontainer-launcher.ps1'),
    ],
    {
      cwd: PROJECT_ROOT,
      stdio: 'inherit',
    }
  );
  if (compile.error) throw compile.error;
  if (compile.status !== 0) {
    throw new Error(
      `AppContainer launcher compilation failed with exit code ${compile.status}.`
    );
  }
}

await Promise.all([
  cp(path.join(SOURCE_ROOT, 'workers'), path.join(OUTPUT_ROOT, 'workers'), {
    recursive: true,
    filter: (source) => !source.includes(`${path.sep}__pycache__`),
  }),
  cp(
    path.join(SOURCE_ROOT, 'engines.json'),
    path.join(OUTPUT_ROOT, 'engines.json')
  ),
  cp(path.join(SOURCE_ROOT, 'README.md'), path.join(OUTPUT_ROOT, 'README.md')),
]);

const serviceOutput = path.join(OUTPUT_ROOT, 'service.mjs');
const mainOutput = path.join(DESKTOP_RUNTIME_ROOT, 'main.mjs');
await Promise.all([
  build({
    entryPoints: [path.join(SOURCE_ROOT, 'service.mjs')],
    outfile: serviceOutput,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    legalComments: 'none',
    sourcemap: false,
    logLevel: 'warning',
  }),
  build({
    entryPoints: [path.join(PROJECT_ROOT, 'desktop', 'main.mjs')],
    outfile: mainOutput,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['electron'],
    legalComments: 'none',
    sourcemap: false,
    logLevel: 'warning',
  }),
  cp(
    path.join(PROJECT_ROOT, 'desktop', 'preload.cjs'),
    path.join(DESKTOP_RUNTIME_ROOT, 'preload.cjs')
  ),
  ...(process.platform === 'win32'
    ? [
        mkdir(path.dirname(SANDBOX_OUTPUT), { recursive: true }).then(() =>
          cp(SANDBOX_SOURCE, SANDBOX_OUTPUT)
        ),
      ]
    : []),
]);

const serviceSha256 = createHash('sha256')
  .update(await readFile(serviceOutput))
  .digest('hex');
const mainSha256 = createHash('sha256')
  .update(await readFile(mainOutput))
  .digest('hex');
const sandboxLauncherSha256 =
  process.platform === 'win32'
    ? createHash('sha256')
        .update(await readFile(SANDBOX_OUTPUT))
        .digest('hex')
    : null;
await writeFile(
  path.join(OUTPUT_ROOT, 'runtime.json'),
  `${JSON.stringify(
    {
      schemaVersion: 1,
      builtAt: new Date().toISOString(),
      serviceSha256,
      mainSha256,
      sandboxLauncherSha256,
    },
    null,
    2
  )}\n`
);

process.stdout.write(
  `Desktop runtime ready: main ${mainSha256.slice(
    0,
    12
  )}, service ${serviceSha256.slice(0, 12)}\n`
);
