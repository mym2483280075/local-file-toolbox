import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'vitest';
import { startStaticServer } from '../../desktop/static-server.mjs';

let temporary;
let server;

afterEach(async () => {
  await server?.close();
  if (temporary) await rm(temporary, { recursive: true, force: true });
});

test('desktop static server resolves locale-prefixed and extensionless pages', async () => {
  temporary = await mkdtemp(path.join(os.tmpdir(), 'lft-desktop-web-'));
  const root = path.join(temporary, 'web');
  await mkdir(root);
  await writeFile(path.join(root, 'toolbox.html'), '<h1>toolbox</h1>');
  await writeFile(path.join(root, 'index.html'), '<h1>index</h1>');
  await writeFile(path.join(root, 'merge-pdf.html'), '<h1>merge</h1>');
  server = await startStaticServer({ root });

  for (const [pathname, expected] of [
    ['/zh', '<h1>index</h1>'],
    ['/zh/', '<h1>index</h1>'],
    ['/zh/merge-pdf.html', '<h1>merge</h1>'],
    ['/zh/merge-pdf', '<h1>merge</h1>'],
    ['/merge-pdf', '<h1>merge</h1>'],
  ]) {
    const response = await fetch(`${server.origin}${pathname}`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), expected);
  }

  const missing = await fetch(`${server.origin}/zh/missing.html`);
  assert.equal(missing.status, 404);
});
