import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFile,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { EngineManager } from '../engine.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(TEST_DIR, '../..');
const LAUNCHER = path.join(
  PROJECT_ROOT,
  'native-service',
  'sandbox',
  'bin',
  'AppContainerLauncher.exe'
);
const QPDF = path.join(
  PROJECT_ROOT,
  'native-service',
  'engines',
  'win32-x64',
  'qpdf',
  'qpdf-12.4.3-msvc64',
  'bin',
  'qpdf.exe'
);
const SAMPLE_PDF = path.join(
  PROJECT_ROOT,
  'src',
  'tests',
  'fixtures',
  'sample.pdf'
);

test(
  'AppContainer denies network and runs qpdf with managed roots',
  { skip: process.platform !== 'win32' },
  async () => {
    assert.equal(
      existsSync(LAUNCHER),
      true,
      'AppContainer launcher is missing'
    );
    const temporary = await mkdtemp(
      path.join(os.tmpdir(), 'lft-appcontainer-')
    );
    const inputRoot = path.join(temporary, 'input');
    await mkdir(inputRoot);
    const profile = `LocalFileToolbox.Test.${process.pid}`;
    try {
      const curl = spawnSync(
        LAUNCHER,
        [
          '--profile',
          profile,
          '--work-dir',
          temporary,
          '--write-root',
          temporary,
          '--',
          path.join(process.env.SystemRoot, 'System32', 'curl.exe'),
          '-sS',
          '--max-time',
          '5',
          '-o',
          'NUL',
          'https://example.com/',
        ],
        {
          encoding: 'utf8',
          timeout: 15_000,
        }
      );
      assert.notEqual(curl.status, 0);
      assert.doesNotMatch(curl.stderr, /APP_CONTAINER_LAUNCH_FAILED/);
      assert.match(curl.stderr, /Could not resolve host|Could not connect/i);

      if (!existsSync(QPDF)) return;
      const sample = path.join(inputRoot, 'sample.pdf');
      await copyFile(SAMPLE_PDF, sample);
      const manifestPath = path.join(temporary, 'engines.json');
      const manifest = JSON.parse(
        await readFile(
          path.join(PROJECT_ROOT, 'native-service', 'engines.json'),
          'utf8'
        )
      );
      await writeFile(
        manifestPath,
        `${JSON.stringify(
          {
            schemaVersion: 1,
            engines: { qpdf: manifest.engines.qpdf },
          },
          null,
          2
        )}\n`
      );
      const manager = new EngineManager({
        manifestPath,
        networkSandbox: true,
        sandboxWorkDir: temporary,
        sandboxReadRoots: [inputRoot],
        sandboxWriteRoots: [temporary],
      });
      await manager.initialize();
      const capabilities = manager.capabilities();
      assert.equal(capabilities.networkSandbox.enabled, true);
      assert.equal(
        capabilities.networkSandbox.mechanism,
        'windows-appcontainer-no-capabilities'
      );
      assert.ok(
        capabilities.engines.every((engine) => engine.networkAccess === 'none')
      );
      const result = await manager.runOperation('pdf.page-count', {
        inputs: [sample],
        options: {},
      });
      assert.equal(result.exitCode, 0);
      assert.match(result.stdout, /^1\s*$/);
    } finally {
      spawnSync(LAUNCHER, ['--cleanup-window-acl', profile], {
        encoding: 'utf8',
      });
      await rm(temporary, { recursive: true, force: true });
    }
  }
);
