import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { createEngineService, resolveExistingFile } from '../service.mjs';

const execFileAsync = promisify(execFile);

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(TEST_DIR, '../..');
const FAKE_ENGINE = path.join(TEST_DIR, 'fake-engine.mjs');
const SAMPLE_PDF = path.join(PROJECT_ROOT, 'src/tests/fixtures/sample.pdf');
const QPDF = path.join(
  PROJECT_ROOT,
  'native-service/engines/win32-x64/qpdf/qpdf-12.4.3-msvc64/bin/qpdf.exe'
);
const PDFCPU = path.join(
  PROJECT_ROOT,
  'native-service/engines/win32-x64/pdfcpu/pdfcpu_0.16.4_Windows_x86_64/pdfcpu.exe'
);
const PIKEPDF_PYTHON = path.join(
  PROJECT_ROOT,
  'native-service/engines/win32-x64/pikepdf/runtime/python.exe'
);
const OCR_PYTHON = path.join(
  PROJECT_ROOT,
  'native-service/engines/win32-x64/ocrmypdf/runtime/python.exe'
);
const TESSERACT = path.join(
  PROJECT_ROOT,
  'native-service/engines/win32-x64/tesseract/tesseract.exe'
);
const LIBVIPS = path.join(
  PROJECT_ROOT,
  'native-service/engines/win32-x64/libvips/vips-dev-8.19/bin/vips.exe'
);
const OPENCV_PYTHON = path.join(
  PROJECT_ROOT,
  'native-service/engines/win32-x64/opencv/runtime/python.exe'
);
const FAKE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFUlEQVR4nGP8z8DQwMDAwMAEIkAYABglAYOd/VRoAAAAAElFTkSuQmCC',
  'base64'
);

test('Windows file virtualization keeps root-aligned input paths', async () => {
  const temporary = await makeTemporaryWorkspace();
  const root = path.join(temporary, 'root');
  const filePath = path.join(root, 'document.pdf');
  const virtualPath = path.join(temporary, 'virtual', 'document.pdf');
  try {
    await Promise.all([
      mkdir(root, { recursive: true }),
      mkdir(path.dirname(virtualPath), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(filePath, SAMPLE_PDF),
      writeFile(virtualPath, SAMPLE_PDF),
    ]);
    const resolved = await resolveExistingFile(filePath, [root], 'input file', {
      platform: 'win32',
      realpath: async (value) =>
        path.resolve(value) === path.resolve(filePath) ? virtualPath : value,
    });
    assert.equal(resolved, path.resolve(filePath));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test('service enforces token, origin, and input roots', async () => {
  await withService(async ({ baseUrl, token, outsideFile }) => {
    let response = await fetch(`${baseUrl}/v1/health`);
    assert.equal(response.status, 401);

    response = await fetch(`${baseUrl}/v1/health`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: 'https://example.test',
      },
    });
    assert.equal(response.status, 403);

    response = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'pdf.check',
        inputPaths: [outsideFile],
      }),
    });
    assert.equal(response.status, 403);
    const payload = await response.json();
    assert.equal(payload.error.code, 'PATH_OUTSIDE_ROOT');
  });
});

test('an engine hash mismatch disables that engine and its operations', async () => {
  const temporary = await makeTemporaryWorkspace();
  const inputRoot = path.join(temporary, 'input');
  const outputRoot = path.join(temporary, 'output');
  await Promise.all([mkdir(inputRoot), mkdir(outputRoot)]);
  await copyFile(SAMPLE_PDF, path.join(inputRoot, 'document.pdf'));
  const service = await createEngineService({
    inputRoots: [inputRoot],
    outputRoot,
    stateDir: path.join(temporary, 'state'),
    token: 'hash-test-token',
    networkSandbox: false,
    engineOverrides: {
      qpdf: {
        command: process.execPath,
        args: [FAKE_ENGINE, 'qpdf'],
        executableSha256: '0'.repeat(64),
      },
      pdfcpu: {
        command: process.execPath,
        args: [FAKE_ENGINE, 'pdfcpu'],
      },
      libvips: {
        command: process.execPath,
        args: [FAKE_ENGINE, 'libvips'],
      },
    },
  });
  try {
    const baseUrl = await service.start();
    const response = await api(baseUrl, service.token, '/v1/capabilities');
    const capabilities = await response.json();
    assert.equal(
      capabilities.engines.find((engine) => engine.name === 'qpdf').available,
      false
    );
    assert.equal(
      capabilities.operations.some((operation) => operation.engine === 'qpdf'),
      false
    );
  } finally {
    await service.close();
    await rm(temporary, { recursive: true, force: true });
  }
});

test('service runs a native task and never overwrites its input', async () => {
  await withService(async ({ baseUrl, token, inputFile, outputRoot }) => {
    const before = await readFile(inputFile);
    await copyFile(SAMPLE_PDF, path.join(outputRoot, 'document.pdf'));
    const createResponse = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'pdf.optimize',
        inputPaths: [inputFile],
        outputDirectory: outputRoot,
        outputName: 'document.pdf',
      }),
    });
    assert.equal(createResponse.status, 202);
    const created = await createResponse.json();
    const completed = await waitForTask(baseUrl, token, created.id);
    assert.equal(completed.status, 'succeeded');
    assert.equal(completed.result.file.name, 'document (1).pdf');
    assert.equal(completed.result.file.size > 0, true);

    const original = await readFile(inputFile);
    assert.equal(sha256(original), sha256(before));

    const resultResponse = await api(
      baseUrl,
      token,
      `/v1/tasks/${created.id}/result`
    );
    assert.equal(resultResponse.status, 200);
    const output = Buffer.from(await resultResponse.arrayBuffer());
    assert.equal(output.subarray(0, 5).toString('ascii'), '%PDF-');
  });
});

test('rotation tasks reject angles outside qpdf page-rotation semantics', async () => {
  await withService(async ({ baseUrl, token, inputFile, outputRoot }) => {
    const response = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'pdf.rotate',
        inputPaths: [inputFile],
        outputDirectory: outputRoot,
        options: { rotations: [45] },
      }),
    });
    assert.equal(response.status, 400);
    const payload = await response.json();
    assert.equal(payload.error.code, 'INVALID_ROTATION');
  });
});

test('OCR tasks reject languages outside the managed bundle', async () => {
  await withService(async ({ baseUrl, token, inputFile, outputRoot }) => {
    const response = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'pdf.ocr',
        inputPaths: [inputFile],
        outputDirectory: outputRoot,
        options: { language: 'eng+fra' },
      }),
    });
    assert.equal(response.status, 400);
    const payload = await response.json();
    assert.equal(payload.error.code, 'INVALID_LANGUAGE');
  });
});

test('delete-page tasks reject removing the whole document', async () => {
  await withService(async ({ baseUrl, token, inputFile, outputRoot }) => {
    const response = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'pdf.delete-pages',
        inputPaths: [inputFile],
        outputDirectory: outputRoot,
        options: { pageCount: 1, pagesToDelete: [1] },
      }),
    });
    assert.equal(response.status, 400);
    const payload = await response.json();
    assert.equal(payload.error.code, 'ALL_PAGES_REMOVED');
  });
});

test('organize-page tasks reject page numbers outside the document', async () => {
  await withService(async ({ baseUrl, token, inputFile, outputRoot }) => {
    const response = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'pdf.organize-pages',
        inputPaths: [inputFile],
        outputDirectory: outputRoot,
        options: { pageCount: 2, pages: [1, 3] },
      }),
    });
    assert.equal(response.status, 400);
    const payload = await response.json();
    assert.equal(payload.error.code, 'INVALID_PAGE');
  });
});

test('extract-page tasks reject duplicate page numbers', async () => {
  await withService(async ({ baseUrl, token, inputFile, outputRoot }) => {
    const response = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'pdf.extract-pages',
        inputPaths: [inputFile],
        outputDirectory: outputRoot,
        outputName: 'pages.zip',
        options: {
          pageCount: 2,
          pages: [1, 1],
          baseName: 'document',
        },
      }),
    });
    assert.equal(response.status, 400);
    const payload = await response.json();
    assert.equal(payload.error.code, 'DUPLICATE_PAGE');
  });
});

test('grouped split tasks reject overlapping source pages', async () => {
  await withService(async ({ baseUrl, token, inputFile, outputRoot }) => {
    const response = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'pdf.split-groups',
        inputPaths: [inputFile],
        outputDirectory: outputRoot,
        outputName: 'split.zip',
        options: {
          pageCount: 2,
          groups: [[1], [1]],
          fileNames: ['page-1.pdf', 'page-1-copy.pdf'],
        },
      }),
    });
    assert.equal(response.status, 400);
    const payload = await response.json();
    assert.equal(payload.error.code, 'DUPLICATE_PAGE');
  });
});

test('bookmark split tasks reject invalid hierarchy levels', async () => {
  await withService(async ({ baseUrl, token, inputFile, outputRoot }) => {
    const response = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'pdf.split-bookmarks',
        inputPaths: [inputFile],
        outputDirectory: outputRoot,
        outputName: 'bookmarks.zip',
        options: { pageCount: 1, level: 0 },
      }),
    });
    assert.equal(response.status, 400);
    const payload = await response.json();
    assert.equal(payload.error.code, 'INVALID_OPTIONS');
  });
});

test('submission options reject perspective correction without cropping', async () => {
  await withService(async ({ baseUrl, token, inputFile, outputRoot }) => {
    const response = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'submission.prepare',
        inputPaths: [inputFile],
        outputDirectory: outputRoot,
        outputName: 'invalid-submission.pdf',
        options: { crop: false, perspective: true },
      }),
    });
    assert.equal(response.status, 400);
    const payload = await response.json();
    assert.equal(payload.error.code, 'INVALID_OPTIONS');
  });
});

test('service rejects Windows-unsafe names and non-JSON content types', async () => {
  await withService(async ({ baseUrl, token, inputFile, outputRoot }) => {
    let response = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'pdf.optimize',
        inputPaths: [inputFile],
        outputDirectory: outputRoot,
        outputName: 'report.pdf:stream.pdf',
      }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'INVALID_OUTPUT_NAME');

    response = await api(
      baseUrl,
      token,
      `/v1/uploads?name=${encodeURIComponent('report:stream.pdf')}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/pdf' },
        body: await readFile(SAMPLE_PDF),
      }
    );
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'INVALID_UPLOAD_NAME');

    response = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/jsonp' },
      body: '{}',
    });
    assert.equal(response.status, 400);
    assert.equal(
      (await response.json()).error.code,
      'JSON_CONTENT_TYPE_REQUIRED'
    );
  });
});

test('page and split validators enforce native safety limits', async () => {
  await withService(async ({ baseUrl, token, inputFile, outputRoot }) => {
    let response = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'pdf.extract-pages',
        inputPaths: [inputFile],
        outputDirectory: outputRoot,
        outputName: 'too-many.zip',
        options: {
          pageCount: 3000,
          pages: Array.from({ length: 2001 }, (_, index) => index + 1),
          baseName: 'document',
        },
      }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'INVALID_OPTIONS');

    response = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'pdf.split-groups',
        inputPaths: [inputFile],
        outputDirectory: outputRoot,
        outputName: 'split.zip',
        options: {
          pageCount: 2,
          groups: [[1], [2]],
          fileNames: ['bad:name.pdf', 'second.pdf'],
        },
      }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'INVALID_FILE_NAME');
  });
});

test('image page conversion accepts normalized deskew-disabled options', async () => {
  await withService(async ({ baseUrl, token, inputRoot, outputRoot }) => {
    const imagePath = path.join(inputRoot, 'source.png');
    await writeFile(imagePath, FAKE_PNG);
    const completed = await runTask(baseUrl, token, {
      operation: 'image.to-pdf-a4',
      inputPaths: [imagePath],
      outputDirectory: outputRoot,
      outputName: 'without-deskew.pdf',
      options: {
        deskew: false,
        crop: false,
        perspective: false,
        removeShadow: false,
        dpi: 200,
        pageWidthMm: 210,
        pageHeightMm: 297,
        marginMm: 10,
      },
    });
    assert.equal(completed.status, 'succeeded');
  });
});

test('oversized PDFs are not merged when structure safety cannot be verified', async () => {
  await withService(async ({ baseUrl, token, inputRoot, outputRoot }) => {
    const first = path.join(inputRoot, 'oversized-source.pdf');
    const second = path.join(inputRoot, 'second.pdf');
    await Promise.all([
      copyFile(SAMPLE_PDF, first),
      copyFile(SAMPLE_PDF, second),
    ]);
    const response = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'submission.prepare',
        inputPaths: [first, second],
        outputDirectory: outputRoot,
        outputName: 'unsafe-mix.pdf',
        options: { normalizePdf: true, ocr: false },
      }),
    });
    assert.equal(response.status, 202);
    const created = await response.json();
    const completed = await waitForTask(baseUrl, token, created.id);
    assert.equal(completed.status, 'failed');
    assert.equal(completed.error.code, 'STRUCTURED_PDF_MERGE_UNSAFE');
  });
});

test('bookmark split rejects destinations beyond the PDF page count', async () => {
  await withService(async ({ baseUrl, token, inputRoot, outputRoot }) => {
    const source = path.join(inputRoot, 'invalid-bookmarks-source.pdf');
    await copyFile(SAMPLE_PDF, source);
    const response = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'pdf.split-bookmarks',
        inputPaths: [source],
        outputDirectory: outputRoot,
        outputName: 'bookmarks.zip',
        options: { pageCount: 2, level: 'all' },
      }),
    });
    assert.equal(response.status, 202);
    const created = await response.json();
    const completed = await waitForTask(baseUrl, token, created.id);
    assert.equal(completed.status, 'failed');
    assert.equal(completed.error.code, 'INVALID_BOOKMARKS');
  });
});

test('PDF input headers are accepted anywhere in the first 1024 bytes', async () => {
  await withService(async ({ baseUrl, token, inputRoot }) => {
    const source = path.join(inputRoot, 'leading-comment.pdf');
    await writeFile(
      source,
      Buffer.concat([Buffer.alloc(64, 0x20), await readFile(SAMPLE_PDF)])
    );
    const completed = await runTask(baseUrl, token, {
      operation: 'pdf.check',
      inputPaths: [source],
    });
    assert.equal(completed.status, 'succeeded');
  });
});

test('browser uploads run in managed storage and can be cleaned up', async () => {
  await withService(async ({ baseUrl, token, stateDir }) => {
    const uploadResponse = await api(
      baseUrl,
      token,
      '/v1/uploads?name=uploaded.pdf',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/pdf' },
        body: await readFile(SAMPLE_PDF),
      }
    );
    assert.equal(uploadResponse.status, 201);
    const upload = await uploadResponse.json();
    assert.match(upload.uploadId, /^[0-9a-f-]{36}$/i);
    assert.equal(upload.size > 0, true);

    const createResponse = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'pdf.repair',
        uploadIds: [upload.uploadId],
        outputName: 'uploaded-repaired.pdf',
      }),
    });
    assert.equal(createResponse.status, 202);
    const created = await createResponse.json();
    assert.equal(created.request.managedOutput, true);
    const completed = await waitForTask(baseUrl, token, created.id);
    assert.equal(completed.status, 'succeeded');

    const resultResponse = await api(
      baseUrl,
      token,
      `/v1/tasks/${created.id}/result`
    );
    const result = Buffer.from(await resultResponse.arrayBuffer());
    assert.equal(result.subarray(0, 5).toString('ascii'), '%PDF-');

    const uploadedPath = path.join(
      stateDir,
      'uploads',
      `${upload.uploadId}.pdf`
    );
    const managedOutputPath = path.join(
      stateDir,
      'browser-output',
      completed.result.file.name
    );
    const uploadedMetadata = path.join(
      stateDir,
      'uploads',
      `${upload.uploadId}.meta.json`
    );
    assert.equal(await fileExists(uploadedPath), true);
    assert.equal(await fileExists(uploadedMetadata), true);
    assert.equal(await fileExists(managedOutputPath), true);

    const deleteResponse = await api(
      baseUrl,
      token,
      `/v1/tasks/${created.id}`,
      { method: 'DELETE' }
    );
    assert.equal(deleteResponse.status, 200);
    assert.equal(await fileExists(uploadedPath), false);
    assert.equal(await fileExists(uploadedMetadata), false);
    assert.equal(await fileExists(managedOutputPath), false);
  });
});

test('deleting one task preserves uploads still used by another task', async () => {
  await withService(async ({ baseUrl, token, stateDir }) => {
    const uploadResponse = await api(
      baseUrl,
      token,
      '/v1/uploads?name=shared.pdf',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/pdf' },
        body: await readFile(SAMPLE_PDF),
      }
    );
    assert.equal(uploadResponse.status, 201);
    const upload = await uploadResponse.json();
    const first = await runTask(baseUrl, token, {
      operation: 'pdf.optimize',
      uploadIds: [upload.uploadId],
      outputName: 'shared-a.pdf',
    });
    const second = await runTask(baseUrl, token, {
      operation: 'pdf.optimize',
      uploadIds: [upload.uploadId],
      outputName: 'shared-b.pdf',
    });

    let response = await api(baseUrl, token, `/v1/tasks/${first.id}`, {
      method: 'DELETE',
    });
    assert.equal(response.status, 200);
    const uploadedPath = path.join(
      stateDir,
      'uploads',
      `${upload.uploadId}.pdf`
    );
    assert.equal(await fileExists(uploadedPath), true);

    const third = await runTask(baseUrl, token, {
      operation: 'pdf.optimize',
      uploadIds: [upload.uploadId],
      outputName: 'shared-c.pdf',
    });
    response = await api(baseUrl, token, `/v1/tasks/${second.id}`, {
      method: 'DELETE',
    });
    assert.equal(response.status, 200);
    assert.equal(await fileExists(uploadedPath), true);

    response = await api(baseUrl, token, `/v1/tasks/${third.id}`, {
      method: 'DELETE',
    });
    assert.equal(response.status, 200);
    assert.equal(await fileExists(uploadedPath), false);
  });
});

test('browser page extraction returns a ZIP and cleans managed files', async () => {
  await withService(async ({ baseUrl, token, stateDir }) => {
    const uploadResponse = await api(
      baseUrl,
      token,
      '/v1/uploads?name=browser.pdf',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/pdf' },
        body: await readFile(SAMPLE_PDF),
      }
    );
    const upload = await uploadResponse.json();
    const created = await runTask(baseUrl, token, {
      operation: 'pdf.extract-pages',
      uploadIds: [upload.uploadId],
      outputName: 'browser-extracted.zip',
      options: {
        pageCount: 1,
        pages: [1],
        baseName: 'browser',
      },
    });
    const result = await api(baseUrl, token, `/v1/tasks/${created.id}/result`);
    assert.equal(result.headers.get('content-type'), 'application/zip');
    assert.equal(
      Buffer.from(await result.arrayBuffer())
        .subarray(0, 2)
        .toString(),
      'PK'
    );

    const managedOutput = path.join(
      stateDir,
      'browser-output',
      created.result.file.name
    );
    assert.equal(await fileExists(managedOutput), true);
    const cleanup = await api(baseUrl, token, `/v1/tasks/${created.id}`, {
      method: 'DELETE',
    });
    assert.equal(cleanup.status, 200);
    assert.equal(await fileExists(managedOutput), false);
    assert.equal(
      await fileExists(
        path.join(stateDir, 'uploads', `${upload.uploadId}.pdf`)
      ),
      false
    );
  });
});

test('managed image uploads run a libvips task and return JPEG', async () => {
  await withService(async ({ baseUrl, token, stateDir }) => {
    const uploadResponse = await api(
      baseUrl,
      token,
      '/v1/uploads?name=large.png',
      {
        method: 'POST',
        headers: { 'Content-Type': 'image/png' },
        body: FAKE_PNG,
      }
    );
    assert.equal(uploadResponse.status, 201);
    const upload = await uploadResponse.json();
    assert.equal(upload.kind, 'image');
    assert.equal(upload.mimeType, 'image/png');

    const created = await runTask(baseUrl, token, {
      operation: 'image.resize-jpeg',
      uploadIds: [upload.uploadId],
      outputName: 'large-compressed.jpg',
      options: { maxEdge: 512, quality: 75 },
    });
    assert.equal(created.result.file.name, 'large-compressed.jpg');
    const resultResponse = await api(
      baseUrl,
      token,
      `/v1/tasks/${created.id}/result`
    );
    assert.equal(resultResponse.headers.get('content-type'), 'image/jpeg');
    const result = Buffer.from(await resultResponse.arrayBuffer());
    assert.deepEqual([...result.subarray(0, 3)], [0xff, 0xd8, 0xff]);

    const cleanup = await api(baseUrl, token, `/v1/tasks/${created.id}`, {
      method: 'DELETE',
    });
    assert.equal(cleanup.status, 200);
    assert.equal(
      await fileExists(
        path.join(stateDir, 'uploads', `${upload.uploadId}.png`)
      ),
      false
    );
    assert.equal(
      await fileExists(
        path.join(stateDir, 'browser-output', 'large-compressed.jpg')
      ),
      false
    );
  });
});

test('managed tasks derive output names from the original upload name', async () => {
  await withService(async ({ baseUrl, token }) => {
    const uploadResponse = await api(
      baseUrl,
      token,
      '/v1/uploads?name=original-photo.png',
      {
        method: 'POST',
        headers: { 'Content-Type': 'image/png' },
        body: FAKE_PNG,
      }
    );
    assert.equal(uploadResponse.status, 201);
    const upload = await uploadResponse.json();
    const completed = await runTask(baseUrl, token, {
      operation: 'image.resize-jpeg',
      uploadIds: [upload.uploadId],
      options: { maxEdge: 512, quality: 75 },
    });
    assert.equal(completed.result.file.name, 'original-photo-compressed.jpg');
  });
});

test('managed image deskew returns PNG and a detection report', async () => {
  await withService(async ({ baseUrl, token }) => {
    const uploadResponse = await api(
      baseUrl,
      token,
      '/v1/uploads?name=skewed.png',
      {
        method: 'POST',
        headers: { 'Content-Type': 'image/png' },
        body: FAKE_PNG,
      }
    );
    const upload = await uploadResponse.json();

    const created = await runTask(baseUrl, token, {
      operation: 'image.deskew-png',
      uploadIds: [upload.uploadId],
      outputName: 'skewed-deskewed.png',
      options: { threshold: 0.5, maxEdge: 4000 },
    });
    assert.equal(created.result.file.name, 'skewed-deskewed.png');
    assert.deepEqual(JSON.parse(created.result.report), {
      detectedAngle: 7,
      appliedAngle: -7,
      corrected: true,
      width: 2,
      height: 2,
    });

    const resultResponse = await api(
      baseUrl,
      token,
      `/v1/tasks/${created.id}/result`
    );
    assert.equal(resultResponse.headers.get('content-type'), 'image/png');
    const result = Buffer.from(await resultResponse.arrayBuffer());
    assert.deepEqual(
      [...result.subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    );
  });
});

test('submission workflow prepares mixed PDF and image inputs', async () => {
  await withService(async ({ baseUrl, token }) => {
    const pdfUploadResponse = await api(
      baseUrl,
      token,
      '/v1/uploads?name=form.pdf',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/pdf' },
        body: await readFile(SAMPLE_PDF),
      }
    );
    const pdfUpload = await pdfUploadResponse.json();
    const imageUploadResponse = await api(
      baseUrl,
      token,
      '/v1/uploads?name=photo.png',
      {
        method: 'POST',
        headers: { 'Content-Type': 'image/png' },
        body: FAKE_PNG,
      }
    );
    const imageUpload = await imageUploadResponse.json();

    const prepared = await runTask(baseUrl, token, {
      operation: 'submission.prepare',
      uploadIds: [pdfUpload.uploadId, imageUpload.uploadId],
      outputName: 'application-package.pdf',
      options: {
        deskew: true,
        ocr: true,
        crop: true,
        perspective: true,
        removeShadow: true,
        normalizePdf: true,
        dpi: 200,
        marginMm: 10,
      },
    });
    assert.equal(prepared.result.file.name, 'application-package.pdf');
    assert.equal(prepared.progress.percent, 100);
    assert.equal(prepared.progress.stage, 'completed');
    assert.deepEqual(JSON.parse(prepared.result.report), {
      schemaVersion: 1,
      workflow: 'submission.prepare',
      inputCount: 2,
      pdfInputCount: 1,
      imageInputCount: 1,
      pageCount: 2,
      outputBytes: (await readFile(SAMPLE_PDF)).length,
      paper: 'A4',
      paperWidthMm: 210,
      paperHeightMm: 297,
      dpi: 200,
      marginMm: 10,
      deskewEnabled: true,
      cropEnabled: true,
      perspectiveEnabled: true,
      shadowRemovalEnabled: true,
      pdfNormalizationEnabled: true,
      ocrEnabled: true,
      metadataRemoved: true,
      targetBytes: 0,
      targetMet: true,
      targetCompressionAttempted: false,
      targetCompressionMethods: [],
      targetInitialBytes: (await readFile(SAMPLE_PDF)).length,
      targetReason: 'disabled',
      warnings: [],
      rasterPageCount: 1,
      normalizedPdfPageCount: 0,
      pdfNormalizedCount: 0,
      pdfPreservedCount: 1,
      cropAppliedCount: 1,
      perspectiveAppliedCount: 1,
      shadowRemovedCount: 1,
      validation: 'validation ok',
      ocrReport: 'fake ocrmypdf output written',
      pdfs: [
        {
          name: 'form.pdf',
          action: 'preserved-text',
          pageCount: 2,
          digitalPageCount: 2,
          textCharCount: 2400,
          annotationCount: 0,
          attachmentCount: 0,
          outlineCount: 0,
          hasAcroForm: false,
          hasStructureTree: false,
          preserveReasons: ['text'],
          renderedPageCount: 0,
          warnings: [
            {
              code: 'DIGITAL_PDF_PRESERVED',
              message:
                '检测到可提取文字，为避免丢失文字层、表单或结构，整份 PDF 保持原内容。',
            },
          ],
        },
      ],
      images: [
        {
          name: 'photo.png',
          sourceType: 'image',
          mode: 'to-pdf-a4',
          detectedAngle: 0,
          appliedAngle: 0,
          corrected: false,
          cropEnabled: true,
          cropApplied: true,
          cropMethod: 'perspective',
          perspectiveEnabled: true,
          perspectiveApplied: true,
          documentAreaRatio: 0.62,
          shadowRemovalEnabled: true,
          shadowRemoved: true,
          shadowVariation: 37.5,
          dpi: 200,
          pageWidthMm: 210,
          pageHeightMm: 297,
          marginMm: 10,
          pageWidth: 1654,
          pageHeight: 2339,
          imageWidth: 1000,
          imageHeight: 1000,
          warnings: [],
        },
      ],
    });

    const resultResponse = await api(
      baseUrl,
      token,
      `/v1/tasks/${prepared.id}/result`
    );
    assert.equal(resultResponse.headers.get('content-type'), 'application/pdf');
    const result = Buffer.from(await resultResponse.arrayBuffer());
    assert.equal(result.subarray(0, 5).toString('ascii'), '%PDF-');
  });
});

test('service can cancel a running task and retry it', async () => {
  await withService(async ({ baseUrl, token, inputRoot, outputRoot }) => {
    const slowInput = path.join(inputRoot, 'slow-document.pdf');
    await copyFile(SAMPLE_PDF, slowInput);
    const createResponse = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'pdf.optimize',
        inputPaths: [slowInput],
        outputDirectory: outputRoot,
      }),
    });
    assert.equal(createResponse.status, 202);
    const created = await createResponse.json();
    await waitForStatus(baseUrl, token, created.id, 'running');

    const cancelResponse = await api(
      baseUrl,
      token,
      `/v1/tasks/${created.id}/cancel`,
      { method: 'POST' }
    );
    assert.equal(cancelResponse.status, 202);
    const cancelled = await waitForStatus(
      baseUrl,
      token,
      created.id,
      'cancelled'
    );
    assert.equal(cancelled.error.code, 'CANCELLED');

    const retryResponse = await api(
      baseUrl,
      token,
      `/v1/tasks/${created.id}/retry`,
      { method: 'POST' }
    );
    assert.equal(retryResponse.status, 202);
    const queued = await retryResponse.json();
    assert.equal(queued.status, 'queued');
    assert.equal(queued.error, null);
    assert.equal(queued.progress.percent, 0);
    assert.equal(queued.progress.stage, 'queued');
  });
});

test('pdfcpu validation is exposed when the engine is available', async () => {
  await withService(async ({ baseUrl, token, inputFile }) => {
    const capabilitiesResponse = await api(baseUrl, token, '/v1/capabilities');
    const capabilities = await capabilitiesResponse.json();
    assert.equal(
      capabilities.operations.some(
        (operation) => operation.id === 'pdf.validate'
      ),
      true
    );

    const createResponse = await api(baseUrl, token, '/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'pdf.validate',
        inputPaths: [inputFile],
      }),
    });
    const created = await createResponse.json();
    const completed = await waitForTask(baseUrl, token, created.id);
    assert.equal(completed.status, 'succeeded');
    assert.equal(completed.result.type, 'report');
  });
});

test('service marks unfinished tasks interrupted and allows explicit retry', async () => {
  const temporary = await makeTemporaryWorkspace();
  const inputRoot = path.join(temporary, 'input');
  const outputRoot = path.join(temporary, 'output');
  const stateDir = path.join(temporary, 'state');
  const tasksDir = path.join(stateDir, 'tasks');
  await Promise.all([
    mkdir(inputRoot),
    mkdir(outputRoot),
    mkdir(tasksDir, { recursive: true }),
  ]);
  const inputFile = path.join(inputRoot, 'recover.pdf');
  await copyFile(SAMPLE_PDF, inputFile);
  const inputStat = await stat(inputFile);
  const now = new Date().toISOString();
  const taskId = randomUUID();
  await writeFile(
    path.join(tasksDir, `${taskId}.json`),
    JSON.stringify({
      schemaVersion: 1,
      id: taskId,
      operation: 'pdf.optimize',
      status: 'running',
      engine: { name: 'qpdf', version: '12.4.3' },
      request: {
        operation: 'pdf.optimize',
        inputs: [
          {
            path: inputFile,
            size: inputStat.size,
            modifiedAt: inputStat.mtimeMs,
          },
        ],
        outputDirectory: outputRoot,
        outputName: 'recover-optimized.pdf',
      },
      attempts: 1,
      createdAt: now,
      updatedAt: now,
      startedAt: now,
      finishedAt: null,
      error: null,
      result: null,
    })
  );

  const service = await createEngineService({
    inputRoots: [inputRoot],
    outputRoot,
    stateDir,
    token: 'recovery-token',
    networkSandbox: false,
    allowedOrigins: [],
    engineOverrides: {
      qpdf: {
        command: process.execPath,
        args: [FAKE_ENGINE, 'qpdf'],
      },
      pdfcpu: {
        command: process.execPath,
        args: [FAKE_ENGINE, 'pdfcpu'],
      },
      libvips: {
        command: process.execPath,
        args: [FAKE_ENGINE, 'libvips'],
      },
    },
  });
  try {
    const baseUrl = await service.start();
    const interruptedResponse = await api(
      baseUrl,
      service.token,
      `/v1/tasks/${taskId}`
    );
    const interrupted = await interruptedResponse.json();
    assert.equal(interrupted.status, 'interrupted');
    assert.equal(interrupted.error.code, 'SERVICE_INTERRUPTED');

    const retryResponse = await api(
      baseUrl,
      service.token,
      `/v1/tasks/${taskId}/retry`,
      { method: 'POST' }
    );
    assert.equal(retryResponse.status, 202);
    const completed = await waitForTask(baseUrl, service.token, taskId);
    assert.equal(completed.status, 'succeeded');
  } finally {
    await service.close();
    await rm(temporary, { recursive: true, force: true });
  }
});

test(
  'real native PDF, OCR, and image engines process and validate files',
  {
    skip:
      !(await fileExists(QPDF)) ||
      !(await fileExists(PDFCPU)) ||
      !(await fileExists(PIKEPDF_PYTHON)) ||
      !(await fileExists(OCR_PYTHON)) ||
      !(await fileExists(TESSERACT)) ||
      !(await fileExists(LIBVIPS)) ||
      !(await fileExists(OPENCV_PYTHON)),
  },
  async () => {
    const temporary = await makeTemporaryWorkspace();
    const inputRoot = path.join(temporary, 'files');
    await mkdir(inputRoot);
    const inputFile = path.join(inputRoot, 'real-document.pdf');
    const secondFile = path.join(inputRoot, 'real-document-2.pdf');
    const thirdFile = path.join(inputRoot, 'real-document-3.pdf');
    const fourthFile = path.join(inputRoot, 'real-document-4.pdf');
    await copyFile(SAMPLE_PDF, inputFile);
    await copyFile(SAMPLE_PDF, secondFile);
    await copyFile(SAMPLE_PDF, thirdFile);
    await copyFile(SAMPLE_PDF, fourthFile);
    const service = await createEngineService({
      inputRoots: [inputRoot],
      outputRoot: inputRoot,
      stateDir: path.join(temporary, 'state'),
      token: 'real-engine-test-token',
      networkSandbox: true,
      allowedOrigins: [],
    });
    try {
      const baseUrl = await service.start();
      const capabilitiesResponse = await api(
        baseUrl,
        service.token,
        '/v1/capabilities'
      );
      const capabilities = await capabilitiesResponse.json();
      assert.equal(
        capabilities.engines.find((engine) => engine.name === 'ocrmypdf')
          .available,
        true
      );
      assert.equal(
        capabilities.operations.some((operation) => operation.id === 'pdf.ocr'),
        true
      );
      assert.equal(
        capabilities.engines.find((engine) => engine.name === 'libvips')
          .available,
        true
      );
      assert.equal(
        capabilities.operations.some(
          (operation) => operation.id === 'image.resize-jpeg'
        ),
        true
      );
      assert.equal(
        capabilities.engines.find((engine) => engine.name === 'opencv')
          .available,
        true
      );
      assert.equal(
        capabilities.operations.some(
          (operation) => operation.id === 'image.deskew-png'
        ),
        true
      );
      assert.equal(
        capabilities.operations.some(
          (operation) => operation.id === 'submission.prepare'
        ),
        true
      );

      const sourceImage = path.join(inputRoot, 'large-photo.jpg');
      await execFileAsync(OCR_PYTHON, [
        '-c',
        `
from PIL import Image, ImageDraw
import sys
image = Image.new("RGB", (2400, 1600), (245, 245, 245))
draw = ImageDraw.Draw(image)
draw.rectangle((200, 200, 2200, 1400), fill=(35, 95, 210))
exif = Image.Exif()
exif[271] = "SensitiveCamera"
exif[274] = 6
image.save(sys.argv[1], "JPEG", quality=96, exif=exif)
`,
        sourceImage,
      ]);
      const resizedImage = await runTask(baseUrl, service.token, {
        operation: 'image.resize-webp',
        inputPaths: [sourceImage],
        outputDirectory: inputRoot,
        outputName: 'large-photo-compressed.webp',
        options: { maxEdge: 800, quality: 70 },
      });
      const resizedImagePath = path.join(
        inputRoot,
        resizedImage.result.file.name
      );
      const imageInfo = await execFileAsync(OCR_PYTHON, [
        '-c',
        `
from PIL import Image
import sys
with Image.open(sys.argv[1]) as image:
    print(image.format)
    print(image.size[0])
    print(image.size[1])
    print(len(image.getexif()))
`,
        resizedImagePath,
      ]);
      const [imageFormat, resizedWidth, resizedHeight, exifCount] =
        imageInfo.stdout.trim().split(/\s+/);
      assert.equal(imageFormat, 'WEBP');
      assert.equal(Math.max(Number(resizedWidth), Number(resizedHeight)), 800);
      assert.equal(exifCount, '0');

      const transparentImage = path.join(inputRoot, 'transparent.png');
      await execFileAsync(OPENCV_PYTHON, [
        '-c',
        `
from PIL import Image, ImageDraw
import sys
image = Image.new("RGBA", (600, 400), (0, 0, 0, 0))
draw = ImageDraw.Draw(image)
draw.rectangle((130, 80, 470, 320), fill=(25, 45, 80, 255))
image.save(sys.argv[1], "PNG")
`,
        transparentImage,
      ]);
      const transparentOutput = await runTask(baseUrl, service.token, {
        operation: 'image.deskew-png',
        inputPaths: [transparentImage],
        outputDirectory: inputRoot,
        outputName: 'transparent-deskewed.png',
        options: { threshold: 0.5, maxEdge: 1200, quality: 80 },
      });
      const transparentPixel = await execFileAsync(OCR_PYTHON, [
        '-c',
        `
from PIL import Image
import sys
with Image.open(sys.argv[1]) as image:
    rgb = image.convert("RGB")
    print(*rgb.getpixel((0, 0)))
`,
        path.join(inputRoot, transparentOutput.result.file.name),
      ]);
      assert.deepEqual(
        transparentPixel.stdout.trim().split(/\s+/).map(Number),
        [255, 255, 255]
      );

      const skewedImage = path.join(inputRoot, 'skewed-document.png');
      const textFont = path.join(
        PROJECT_ROOT,
        'public/ocr/fonts/NotoSans-Regular.ttf'
      );
      await execFileAsync(OPENCV_PYTHON, [
        '-c',
        `
from PIL import Image, ImageDraw, ImageFont
import sys
image = Image.new("RGB", (1800, 1200), "white")
draw = ImageDraw.Draw(image)
font = ImageFont.truetype(sys.argv[1], 64)
for index in range(5):
    draw.text(
        (180, 180 + index * 150),
        "LOCAL FILE TOOLBOX DESKEW TEST",
        font=font,
        fill="black",
    )
image.rotate(7, expand=True, fillcolor="white").save(sys.argv[2])
`,
        textFont,
        skewedImage,
      ]);
      const deskewed = await runTask(baseUrl, service.token, {
        operation: 'image.deskew-webp',
        inputPaths: [skewedImage],
        outputDirectory: inputRoot,
        outputName: 'skewed-deskewed.webp',
        options: { threshold: 0.5, maxEdge: 1200, quality: 70 },
      });
      const firstReport = JSON.parse(deskewed.result.report);
      assert.equal(firstReport.corrected, true);
      assert.ok(Math.abs(firstReport.detectedAngle - 7) < 0.2);
      assert.ok(Math.abs(firstReport.appliedAngle + 7) < 0.2);
      assert.equal(Math.max(firstReport.width, firstReport.height), 1200);

      const secondPass = await runTask(baseUrl, service.token, {
        operation: 'image.deskew-png',
        inputPaths: [path.join(inputRoot, deskewed.result.file.name)],
        outputDirectory: inputRoot,
        outputName: 'skewed-deskewed-second.png',
        options: { threshold: 0.5, maxEdge: 1200 },
      });
      const secondReport = JSON.parse(secondPass.result.report);
      assert.equal(secondReport.corrected, false);
      assert.ok(Math.abs(secondReport.detectedAngle) < 0.5);

      const submission = await runTask(baseUrl, service.token, {
        operation: 'submission.prepare',
        inputPaths: [inputFile, skewedImage],
        outputDirectory: inputRoot,
        outputName: 'submission-package.pdf',
        options: {
          deskew: true,
          ocr: true,
          crop: false,
          perspective: false,
          removeShadow: false,
          normalizePdf: true,
          dpi: 200,
          marginMm: 10,
        },
      });
      const submissionReport = JSON.parse(submission.result.report);
      assert.equal(submissionReport.inputCount, 2);
      assert.equal(submissionReport.pdfInputCount, 1);
      assert.equal(submissionReport.imageInputCount, 1);
      assert.equal(submissionReport.pageCount, 2);
      assert.equal(submissionReport.metadataRemoved, true);
      assert.equal(submissionReport.pdfNormalizationEnabled, true);
      assert.equal(submissionReport.pdfPreservedCount, 1);
      assert.equal(submissionReport.pdfs[0].action, 'preserved-text');
      assert.ok(submissionReport.pdfs[0].textCharCount > 0);
      assert.equal(submissionReport.ocrEnabled, true);
      assert.equal(submissionReport.images[0].name, 'skewed-document.png');
      assert.equal(submissionReport.images[0].corrected, true);
      const submissionText = await execFileAsync(OCR_PYTHON, [
        '-c',
        `
from pdfminer.high_level import extract_text
import sys
sys.stdout.reconfigure(encoding="utf-8")
print(extract_text(sys.argv[1]))
`,
        path.join(inputRoot, submission.result.file.name),
      ]);
      assert.match(
        submissionText.stdout.replace(/\s+/g, ''),
        /LOCALFILETOOLBOXDESKEWTEST/
      );

      const perspectiveImage = path.join(
        inputRoot,
        'perspective-shadow-document.png'
      );
      const featurelessImage = path.join(inputRoot, 'featureless.png');
      const imageOnlyPdf = path.join(inputRoot, 'image-only-scan.pdf');
      await execFileAsync(OPENCV_PYTHON, [
        '-c',
        `
import cv2
import numpy as np
import sys
from PIL import Image, ImageDraw, ImageFont

perspective_output, fallback_output, image_only_pdf, font_path = sys.argv[1:5]
page_width, page_height = 900, 1200
page = Image.new("RGB", (page_width, page_height), (246, 244, 238))
draw = ImageDraw.Draw(page)
heading = ImageFont.truetype(font_path, 36)
body = ImageFont.truetype(font_path, 24)
draw.text((80, 70), "LOCAL FILE TOOLBOX", font=heading, fill=(20, 24, 32))
draw.text((80, 125), "PV1.1 PERSPECTIVE + SHADOW", font=body, fill=(55, 60, 70))
for index in range(10):
    y = 220 + index * 78
    draw.line((80, y, 800 if index % 3 else 650, y), fill=(35, 38, 45), width=4)
    draw.text(
        (80, y + 12),
        "Submission field %d: local processing" % (index + 1),
        font=body,
        fill=(55, 58, 65),
    )
page_array = np.asarray(page).astype(np.float32)
y_gradient = np.linspace(0.68, 1.0, page_height, dtype=np.float32)[:, None]
x_gradient = np.linspace(1.0, 0.9, page_width, dtype=np.float32)[None, :]
shade = np.clip(y_gradient * x_gradient, 0.55, 1.0)[..., None]
page_array = np.clip(page_array * shade + 8, 0, 255).astype(np.uint8)

canvas = np.full((1100, 1500, 3), (72, 83, 91), dtype=np.uint8)
noise = np.random.default_rng(42).normal(0, 8, canvas.shape).astype(np.int16)
canvas = np.clip(canvas.astype(np.int16) + noise, 0, 255).astype(np.uint8)
source = np.float32(
    [
        [0, 0],
        [page_width - 1, 0],
        [page_width - 1, page_height - 1],
        [0, page_height - 1],
    ]
)
target = np.float32([[235, 110], [1260, 165], [1160, 980], [150, 910]])
matrix = cv2.getPerspectiveTransform(source, target)
mask = np.zeros(canvas.shape[:2], dtype=np.uint8)
cv2.fillConvexPoly(mask, target.astype(np.int32), 255)
warped = cv2.warpPerspective(page_array, matrix, (canvas.shape[1], canvas.shape[0]))
canvas[mask > 0] = warped[mask > 0]
cv2.imwrite(perspective_output, cv2.cvtColor(canvas, cv2.COLOR_RGB2BGR))

featureless = np.full((1000, 1400, 3), 128, dtype=np.uint8)
cv2.imwrite(fallback_output, featureless)

scan_canvas = Image.new("RGB", (1200, 1700), (82, 88, 94))
scan_draw = ImageDraw.Draw(scan_canvas)
scan_draw.rectangle((90, 80, 1110, 1620), fill="white")
scan_draw.text((160, 180), "IMAGE-ONLY PDF", font=heading, fill="black")
for index in range(10):
    y = 330 + index * 105
    scan_draw.text(
        (160, y),
        "Normalized scan page line %d" % (index + 1),
        font=body,
        fill=(35, 35, 35),
    )
scan_canvas.save(image_only_pdf, "PDF", resolution=200)
`,
        perspectiveImage,
        featurelessImage,
        imageOnlyPdf,
        textFont,
      ]);

      const perspectiveSubmission = await runTask(baseUrl, service.token, {
        operation: 'submission.prepare',
        inputPaths: [perspectiveImage],
        outputDirectory: inputRoot,
        outputName: 'perspective-shadow-package.pdf',
        options: {
          deskew: true,
          ocr: false,
          crop: true,
          perspective: true,
          removeShadow: true,
          targetBytes: 100 * 1024,
          dpi: 200,
          marginMm: 10,
        },
      });
      const perspectiveReport = JSON.parse(perspectiveSubmission.result.report);
      assert.equal(perspectiveReport.pageCount, 1);
      assert.equal(perspectiveReport.cropAppliedCount, 1);
      assert.equal(perspectiveReport.perspectiveAppliedCount, 1);
      assert.equal(perspectiveReport.shadowRemovedCount, 1);
      assert.equal(perspectiveReport.images[0].cropApplied, true);
      assert.equal(perspectiveReport.images[0].perspectiveApplied, true);
      assert.equal(perspectiveReport.images[0].shadowRemoved, true);
      assert.ok(perspectiveReport.images[0].documentAreaRatio > 0.4);
      assert.ok(perspectiveReport.images[0].documentAreaRatio < 0.7);
      assert.deepEqual(perspectiveReport.images[0].warnings, []);
      assert.equal(perspectiveReport.targetBytes, 100 * 1024);
      assert.equal(perspectiveReport.targetCompressionAttempted, true);
      assert.equal(perspectiveReport.targetMet, false);
      assert.equal(
        perspectiveReport.targetReason,
        'requires-lossy-rasterization'
      );
      assert.ok(
        perspectiveReport.warnings.some(
          (warning) => warning.code === 'TARGET_NOT_MET'
        )
      );

      const renderedPerspective = path.join(
        inputRoot,
        'perspective-shadow-rendered.png'
      );
      await execFileAsync(OCR_PYTHON, [
        '-c',
        `
import pypdfium2 as pdfium
import sys

pdf = pdfium.PdfDocument(sys.argv[1])
page = pdf[0]
bitmap = page.render(scale=1).to_pil()
bitmap.save(sys.argv[2])
print(page.get_size()[0])
print(page.get_size()[1])
`,
        path.join(inputRoot, perspectiveSubmission.result.file.name),
        renderedPerspective,
      ]);
      const pixelCheck = await execFileAsync(OPENCV_PYTHON, [
        '-c',
        `
import cv2
import sys

image = cv2.imread(sys.argv[1], cv2.IMREAD_GRAYSCALE)
height, width = image.shape
inner = image[int(height * 0.3) : int(height * 0.7), int(width * 0.2) : int(width * 0.8)]
white_share = (inner > 240).sum() / inner.size
ink_share = (inner < 120).sum() / inner.size
print(white_share)
print(ink_share)
`,
        renderedPerspective,
      ]);
      const [whiteShare, inkShare] = pixelCheck.stdout
        .trim()
        .split(/\s+/)
        .map(Number);
      assert.ok(whiteShare > 0.8);
      assert.ok(inkShare > 0.005);

      const customPaperTask = await runTask(baseUrl, service.token, {
        operation: 'image.to-pdf-a4',
        inputPaths: [perspectiveImage],
        outputDirectory: inputRoot,
        outputName: 'custom-paper-page.pdf',
        options: {
          deskew: true,
          crop: true,
          perspective: true,
          removeShadow: true,
          dpi: 200,
          pageWidthMm: 100,
          pageHeightMm: 150,
          marginMm: 10,
        },
      });
      const customPaperReport = JSON.parse(customPaperTask.result.report);
      assert.equal(customPaperReport.pageWidthMm, 100);
      assert.equal(customPaperReport.pageHeightMm, 150);
      const customPaperInfo = await execFileAsync(OCR_PYTHON, [
        '-c',
        `
import pypdfium2 as pdfium
import sys
pdf = pdfium.PdfDocument(sys.argv[1])
print(pdf[0].get_size()[0])
print(pdf[0].get_size()[1])
`,
        path.join(inputRoot, customPaperTask.result.file.name),
      ]);
      const [customWidth, customHeight] = customPaperInfo.stdout
        .trim()
        .split(/\s+/)
        .map(Number);
      assert.ok(Math.abs(customWidth - 283.46) < 1);
      assert.ok(Math.abs(customHeight - 425.2) < 1);

      const fallbackSubmission = await runTask(baseUrl, service.token, {
        operation: 'submission.prepare',
        inputPaths: [featurelessImage],
        outputDirectory: inputRoot,
        outputName: 'featureless-fallback.pdf',
        options: {
          deskew: true,
          ocr: false,
          crop: true,
          perspective: true,
          removeShadow: false,
          dpi: 200,
          marginMm: 10,
        },
      });
      const fallbackReport = JSON.parse(fallbackSubmission.result.report);
      assert.equal(fallbackReport.cropAppliedCount, 0);
      assert.equal(fallbackReport.perspectiveAppliedCount, 0);
      assert.equal(fallbackReport.images[0].cropApplied, false);
      assert.equal(fallbackReport.images[0].perspectiveApplied, false);
      assert.equal(fallbackReport.images[0].documentAreaRatio, 0);
      assert.equal(
        fallbackReport.images[0].warnings[0].code,
        'DOCUMENT_BOUNDARY_NOT_FOUND'
      );

      const normalizedPdf = await runTask(baseUrl, service.token, {
        operation: 'submission.prepare',
        inputPaths: [imageOnlyPdf],
        outputDirectory: inputRoot,
        outputName: 'image-only-normalized.pdf',
        options: {
          deskew: true,
          ocr: false,
          crop: true,
          perspective: true,
          removeShadow: true,
          normalizePdf: true,
          dpi: 200,
          marginMm: 10,
        },
      });
      const normalizedPdfReport = JSON.parse(normalizedPdf.result.report);
      assert.equal(normalizedPdfReport.pageCount, 1);
      assert.equal(normalizedPdfReport.pdfNormalizationEnabled, true);
      assert.equal(normalizedPdfReport.pdfNormalizedCount, 1);
      assert.equal(normalizedPdfReport.pdfPreservedCount, 0);
      assert.equal(normalizedPdfReport.normalizedPdfPageCount, 1);
      assert.equal(normalizedPdfReport.rasterPageCount, 1);
      assert.equal(normalizedPdfReport.pdfs[0].action, 'normalized-scan');
      assert.equal(normalizedPdfReport.pdfs[0].textCharCount, 0);
      assert.equal(normalizedPdfReport.images[0].sourceType, 'pdf-page');
      assert.equal(normalizedPdfReport.images[0].cropApplied, true);
      assert.equal(normalizedPdfReport.images[0].perspectiveApplied, true);
      assert.equal(normalizedPdfReport.images[0].shadowRemoved, true);

      const normalizedPdfInfo = await execFileAsync(OCR_PYTHON, [
        '-c',
        `
import pypdfium2 as pdfium
import sys
pdf = pdfium.PdfDocument(sys.argv[1])
print(pdf[0].get_size()[0])
print(pdf[0].get_size()[1])
`,
        path.join(inputRoot, normalizedPdf.result.file.name),
      ]);
      const [normalizedWidth, normalizedHeight] = normalizedPdfInfo.stdout
        .trim()
        .split(/\s+/)
        .map(Number);
      assert.ok(Math.abs(normalizedWidth - 595.28) < 1);
      assert.ok(Math.abs(normalizedHeight - 841.89) < 1);

      const structuredPdf = path.join(inputRoot, 'structured-scan.pdf');
      await execFileAsync(OCR_PYTHON, [
        '-c',
        `
import pikepdf
import sys

pdf = pikepdf.open(sys.argv[1])
with pdf.open_outline() as outline:
    outline.root.append(pikepdf.OutlineItem("Scanned page", 0))
pdf.save(sys.argv[2])
pdf.close()
`,
        imageOnlyPdf,
        structuredPdf,
      ]);
      const structuredSubmission = await runTask(baseUrl, service.token, {
        operation: 'submission.prepare',
        inputPaths: [structuredPdf],
        outputDirectory: inputRoot,
        outputName: 'structured-scan-preserved.pdf',
        options: {
          deskew: true,
          ocr: false,
          crop: true,
          perspective: true,
          removeShadow: true,
          normalizePdf: true,
          dpi: 200,
          marginMm: 10,
        },
      });
      const structuredReport = JSON.parse(structuredSubmission.result.report);
      assert.equal(structuredReport.pdfNormalizedCount, 0);
      assert.equal(structuredReport.pdfPreservedCount, 1);
      assert.equal(structuredReport.pdfs[0].action, 'preserved-structure');
      assert.equal(structuredReport.pdfs[0].outlineCount, 1);
      assert.ok(structuredReport.pdfs[0].preserveReasons.includes('outlines'));
      assert.equal(structuredReport.pdfs[0].renderedPageCount, 0);
      assert.equal(structuredReport.images.length, 0);

      const unsafeMergeResponse = await api(
        baseUrl,
        service.token,
        '/v1/tasks',
        {
          method: 'POST',
          body: JSON.stringify({
            operation: 'submission.prepare',
            inputPaths: [structuredPdf, featurelessImage],
            outputDirectory: inputRoot,
            outputName: 'unsafe-structured-merge.pdf',
            options: {
              deskew: true,
              ocr: false,
              crop: true,
              perspective: true,
              removeShadow: true,
              normalizePdf: true,
              dpi: 200,
              marginMm: 10,
            },
          }),
        }
      );
      assert.equal(unsafeMergeResponse.status, 202);
      const unsafeMergeTask = await unsafeMergeResponse.json();
      const unsafeMergeResult = await waitForTask(
        baseUrl,
        service.token,
        unsafeMergeTask.id
      );
      assert.equal(unsafeMergeResult.status, 'failed');
      assert.equal(unsafeMergeResult.error.code, 'STRUCTURED_PDF_MERGE_UNSAFE');

      const scannedPdf = path.join(inputRoot, 'scanned-document.pdf');
      const notoSans = path.join(
        PROJECT_ROOT,
        'public/ocr/fonts/NotoSansCJKsc-Regular.otf'
      );
      await execFileAsync(OCR_PYTHON, [
        '-c',
        `
from PIL import Image, ImageDraw, ImageFont
import sys
font = ImageFont.truetype(sys.argv[1], 112)
image = Image.new("RGB", (1800, 1200), "white")
draw = ImageDraw.Draw(image)
draw.text((120, 380), "文件工具箱 OCR 2026", font=font, fill="black")
draw.text((120, 620), "LOCAL TOOLBOX OCR 2026", font=font, fill="black")
image.save(sys.argv[2], "PDF", resolution=200)
`,
        notoSans,
        scannedPdf,
      ]);
      const ocrTask = await runTask(baseUrl, service.token, {
        operation: 'pdf.ocr',
        inputPaths: [scannedPdf],
        outputDirectory: inputRoot,
        outputName: 'scanned-searchable.pdf',
        options: {
          language: 'chi_sim+eng',
          mode: 'skip',
          deskew: false,
          optimize: 0,
        },
      });
      const ocrOutput = path.join(inputRoot, ocrTask.result.file.name);
      const ocrText = await execFileAsync(OCR_PYTHON, [
        '-c',
        `
from pdfminer.high_level import extract_text
import sys
sys.stdout.reconfigure(encoding="utf-8")
print(extract_text(sys.argv[1]))
`,
        ocrOutput,
      ]);
      assert.match(ocrText.stdout, /LOCAL TOOLBOX OCR 2026/i);
      assert.match(ocrText.stdout.replace(/\s+/g, ''), /文件工具箱/);

      const optimizeResponse = await api(baseUrl, service.token, '/v1/tasks', {
        method: 'POST',
        body: JSON.stringify({
          operation: 'pdf.optimize',
          inputPaths: [inputFile],
          outputDirectory: inputRoot,
        }),
      });
      const optimizedTask = await optimizeResponse.json();
      const optimized = await waitForTask(
        baseUrl,
        service.token,
        optimizedTask.id
      );
      assert.equal(optimized.status, 'succeeded');

      const outputFile = path.join(inputRoot, optimized.result.file.name);
      const validateResponse = await api(baseUrl, service.token, '/v1/tasks', {
        method: 'POST',
        body: JSON.stringify({
          operation: 'pdf.validate',
          inputPaths: [outputFile],
        }),
      });
      const validateTask = await validateResponse.json();
      const validated = await waitForTask(
        baseUrl,
        service.token,
        validateTask.id
      );
      assert.equal(validated.status, 'succeeded');

      const metadataInput = path.join(inputRoot, 'with-metadata.pdf');
      await execFileAsync(PIKEPDF_PYTHON, [
        '-c',
        `
import pikepdf, sys
pdf = pikepdf.Pdf.open(sys.argv[1])
pdf.docinfo["/Title"] = "Sensitive title"
pdf.docinfo["/Author"] = "Sensitive author"
xmp = pikepdf.Stream(
    pdf,
    b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></x:xmpmeta>',
)
xmp["/Type"] = pikepdf.Name.Metadata
xmp["/Subtype"] = pikepdf.Name.XML
pdf.Root["/Metadata"] = xmp
pdf.trailer["/ID"] = pikepdf.Array(
    [pikepdf.String("sensitive-id"), pikepdf.String("sensitive-id")]
)
pdf.save(sys.argv[2])
`,
        inputFile,
        metadataInput,
      ]);

      const metadataRemoved = await runTask(baseUrl, service.token, {
        operation: 'pdf.remove-metadata',
        inputPaths: [metadataInput],
        outputDirectory: inputRoot,
        outputName: 'metadata-removed.pdf',
      });
      const metadataOutput = path.join(
        inputRoot,
        metadataRemoved.result.file.name
      );
      const metadataCheck = await execFileAsync(PIKEPDF_PYTHON, [
        '-c',
        `
import pikepdf, sys
pdf = pikepdf.Pdf.open(sys.argv[1])
assert len(pdf.docinfo) == 0
assert "/Metadata" not in pdf.Root
assert b"sensitive-id" not in open(sys.argv[1], "rb").read()
print("metadata-clean")
`,
        metadataOutput,
      ]);
      assert.equal(metadataCheck.stdout.trim(), 'metadata-clean');

      const mergeResponse = await api(baseUrl, service.token, '/v1/tasks', {
        method: 'POST',
        body: JSON.stringify({
          operation: 'pdf.merge',
          inputPaths: [inputFile, secondFile],
          outputDirectory: inputRoot,
        }),
      });
      const mergeTask = await mergeResponse.json();
      const merged = await waitForTask(baseUrl, service.token, mergeTask.id);
      assert.equal(merged.status, 'succeeded');

      const bookmarkSourceTask = await runTask(baseUrl, service.token, {
        operation: 'pdf.merge',
        inputPaths: [inputFile, secondFile, thirdFile, fourthFile],
        outputDirectory: inputRoot,
        outputName: 'bookmark-source.pdf',
      });
      const bookmarkSource = path.join(
        inputRoot,
        bookmarkSourceTask.result.file.name
      );
      const bookmarkJson = path.join(inputRoot, 'bookmarks.json');
      const bookmarkedPdf = path.join(inputRoot, 'bookmarked.pdf');
      await writeFile(
        bookmarkJson,
        JSON.stringify({
          header: {
            version: 'test',
            creation: new Date().toISOString(),
            id: [],
          },
          bookmarks: [
            {
              title: 'Start',
              page: 1,
              kids: [
                { title: 'Middle', page: 3 },
                { title: 'End', page: 4 },
              ],
            },
          ],
        })
      );
      await execFileAsync(PDFCPU, [
        '--conf',
        'disable',
        '--offline',
        'bookmarks',
        'import',
        bookmarkSource,
        bookmarkJson,
        bookmarkedPdf,
      ]);
      const bookmarkSplit = await runTask(baseUrl, service.token, {
        operation: 'pdf.split-bookmarks',
        inputPaths: [bookmarkedPdf],
        outputDirectory: inputRoot,
        outputName: 'bookmarks.zip',
        options: { pageCount: 4, level: 2 },
      });
      const bookmarkArchiveResponse = await api(
        baseUrl,
        service.token,
        `/v1/tasks/${bookmarkSplit.id}/result`
      );
      const bookmarkArchive = await JSZip.loadAsync(
        Buffer.from(await bookmarkArchiveResponse.arrayBuffer())
      );
      assert.deepEqual(Object.keys(bookmarkArchive.files), [
        'split-1.pdf',
        'split-2.pdf',
      ]);

      const mergedValidateResponse = await api(
        baseUrl,
        service.token,
        '/v1/tasks',
        {
          method: 'POST',
          body: JSON.stringify({
            operation: 'pdf.validate',
            inputPaths: [path.join(inputRoot, merged.result.file.name)],
          }),
        }
      );
      const mergedValidateTask = await mergedValidateResponse.json();
      const mergedValidated = await waitForTask(
        baseUrl,
        service.token,
        mergedValidateTask.id
      );
      assert.equal(mergedValidated.status, 'succeeded');

      const checked = await runTask(baseUrl, service.token, {
        operation: 'pdf.check',
        inputPaths: [inputFile],
      });
      assert.equal(checked.result.type, 'report');
      assert.match(
        checked.result.report,
        /No syntax or stream encoding errors/i
      );

      for (const operation of ['pdf.compact', 'pdf.linearize', 'pdf.repair']) {
        const processed = await runTask(baseUrl, service.token, {
          operation,
          inputPaths: [inputFile],
          outputDirectory: inputRoot,
        });
        const processedPath = path.join(inputRoot, processed.result.file.name);
        const processedValidation = await runTask(baseUrl, service.token, {
          operation: 'pdf.validate',
          inputPaths: [processedPath],
        });
        assert.equal(processedValidation.status, 'succeeded');
      }

      const rotated = await runTask(baseUrl, service.token, {
        operation: 'pdf.rotate',
        inputPaths: [inputFile],
        outputDirectory: inputRoot,
        options: { rotations: [90] },
      });
      const rotatedValidation = await runTask(baseUrl, service.token, {
        operation: 'pdf.validate',
        inputPaths: [path.join(inputRoot, rotated.result.file.name)],
      });
      assert.equal(rotatedValidation.status, 'succeeded');

      const mixedRotations = await runTask(baseUrl, service.token, {
        operation: 'pdf.rotate',
        inputPaths: [path.join(inputRoot, merged.result.file.name)],
        outputDirectory: inputRoot,
        options: { rotations: [90, -90] },
      });
      const mixedRotationValidation = await runTask(baseUrl, service.token, {
        operation: 'pdf.validate',
        inputPaths: [path.join(inputRoot, mixedRotations.result.file.name)],
      });
      assert.equal(mixedRotationValidation.status, 'succeeded');

      const deletedPages = await runTask(baseUrl, service.token, {
        operation: 'pdf.delete-pages',
        inputPaths: [path.join(inputRoot, merged.result.file.name)],
        outputDirectory: inputRoot,
        options: { pageCount: 2, pagesToDelete: [1] },
      });
      const deletedPageValidation = await runTask(baseUrl, service.token, {
        operation: 'pdf.validate',
        inputPaths: [path.join(inputRoot, deletedPages.result.file.name)],
      });
      assert.equal(deletedPageValidation.status, 'succeeded');

      const organizedPages = await runTask(baseUrl, service.token, {
        operation: 'pdf.organize-pages',
        inputPaths: [path.join(inputRoot, merged.result.file.name)],
        outputDirectory: inputRoot,
        options: { pageCount: 2, pages: [2, 1, 2] },
      });
      const organizedPageValidation = await runTask(baseUrl, service.token, {
        operation: 'pdf.validate',
        inputPaths: [path.join(inputRoot, organizedPages.result.file.name)],
      });
      assert.equal(organizedPageValidation.status, 'succeeded');

      const extractedPages = await runTask(baseUrl, service.token, {
        operation: 'pdf.extract-pages',
        inputPaths: [path.join(inputRoot, merged.result.file.name)],
        outputDirectory: inputRoot,
        outputName: 'extracted-pages.zip',
        options: {
          pageCount: 2,
          pages: [2, 1],
          baseName: 'merged',
        },
      });
      const archiveResponse = await api(
        baseUrl,
        service.token,
        `/v1/tasks/${extractedPages.id}/result`
      );
      assert.equal(
        archiveResponse.headers.get('content-type'),
        'application/zip'
      );
      const archive = await JSZip.loadAsync(
        Buffer.from(await archiveResponse.arrayBuffer())
      );
      assert.deepEqual(Object.keys(archive.files), [
        'merged_page_2.pdf',
        'merged_page_1.pdf',
      ]);

      const groupedSplit = await runTask(baseUrl, service.token, {
        operation: 'pdf.split-groups',
        inputPaths: [path.join(inputRoot, merged.result.file.name)],
        outputDirectory: inputRoot,
        outputName: 'split-groups.zip',
        options: {
          pageCount: 2,
          groups: [[2], [1]],
          fileNames: ['page-2.pdf', 'page-1.pdf'],
        },
      });
      const groupedArchiveResponse = await api(
        baseUrl,
        service.token,
        `/v1/tasks/${groupedSplit.id}/result`
      );
      const groupedArchive = await JSZip.loadAsync(
        Buffer.from(await groupedArchiveResponse.arrayBuffer())
      );
      assert.deepEqual(Object.keys(groupedArchive.files), [
        'page-2.pdf',
        'page-1.pdf',
      ]);

      const uploadResponse = await api(
        baseUrl,
        service.token,
        '/v1/uploads?name=real-browser.pdf',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/pdf' },
          body: await readFile(SAMPLE_PDF),
        }
      );
      assert.equal(uploadResponse.status, 201);
      const upload = await uploadResponse.json();
      const browserRepair = await runTask(baseUrl, service.token, {
        operation: 'pdf.repair',
        uploadIds: [upload.uploadId],
        outputName: 'real-browser-repaired.pdf',
      });
      const browserResult = await api(
        baseUrl,
        service.token,
        `/v1/tasks/${browserRepair.id}/result`
      );
      const browserPdf = Buffer.from(await browserResult.arrayBuffer());
      assert.equal(browserPdf.subarray(0, 5).toString('ascii'), '%PDF-');
      const cleanupResponse = await api(
        baseUrl,
        service.token,
        `/v1/tasks/${browserRepair.id}`,
        { method: 'DELETE' }
      );
      assert.equal(cleanupResponse.status, 200);
    } finally {
      await service.close();
      await rm(temporary, { recursive: true, force: true });
    }
  }
);

async function withService(run) {
  const temporary = await makeTemporaryWorkspace();
  const inputRoot = path.join(temporary, 'input');
  const outsideRoot = path.join(temporary, 'outside');
  const outputRoot = path.join(temporary, 'output');
  const stateDir = path.join(temporary, 'state');
  await Promise.all([mkdir(inputRoot), mkdir(outsideRoot), mkdir(outputRoot)]);
  const inputFile = path.join(inputRoot, 'document.pdf');
  const outsideFile = path.join(outsideRoot, 'outside.pdf');
  await Promise.all([
    copyFile(SAMPLE_PDF, inputFile),
    copyFile(SAMPLE_PDF, outsideFile),
  ]);

  const service = await createEngineService({
    inputRoots: [inputRoot],
    outputRoot,
    stateDir,
    token: 'test-token',
    networkSandbox: false,
    allowedOrigins: ['http://127.0.0.1:5173'],
    engineOverrides: {
      qpdf: {
        command: process.execPath,
        args: [FAKE_ENGINE, 'qpdf'],
      },
      pdfcpu: {
        command: process.execPath,
        args: [FAKE_ENGINE, 'pdfcpu'],
      },
      libvips: {
        command: process.execPath,
        args: [FAKE_ENGINE, 'libvips'],
      },
      opencv: {
        command: process.execPath,
        args: [FAKE_ENGINE, 'opencv'],
      },
      pikepdf: {
        command: process.execPath,
        args: [FAKE_ENGINE, 'pikepdf'],
      },
      ocrmypdf: {
        command: process.execPath,
        args: [FAKE_ENGINE, 'ocrmypdf'],
      },
      tesseract: {
        command: process.execPath,
        args: [FAKE_ENGINE, 'tesseract'],
      },
    },
  });
  try {
    const baseUrl = await service.start();
    await run({
      baseUrl,
      token: service.token,
      inputRoot,
      outputRoot,
      inputFile,
      outsideFile,
      stateDir,
    });
  } finally {
    await service.close();
    await rm(temporary, { recursive: true, force: true });
  }
}

async function makeTemporaryWorkspace() {
  return mkdtemp(path.join(os.tmpdir(), 'local-file-toolbox-test-'));
}

async function api(baseUrl, token, route, init = {}) {
  return fetch(`${baseUrl}${route}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });
}

async function waitForTask(baseUrl, token, id) {
  for (let attempt = 0; attempt < 2400; attempt += 1) {
    const response = await api(baseUrl, token, `/v1/tasks/${id}`);
    const task = await response.json();
    if (
      ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(task.status)
    ) {
      return task;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Task ${id} did not finish.`);
}

async function runTask(baseUrl, token, body) {
  const response = await api(baseUrl, token, '/v1/tasks', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 202);
  const created = await response.json();
  const completed = await waitForTask(baseUrl, token, created.id);
  assert.equal(completed.status, 'succeeded', JSON.stringify(completed.error));
  return completed;
}

async function waitForStatus(baseUrl, token, id, expected) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const response = await api(baseUrl, token, `/v1/tasks/${id}`);
    const task = await response.json();
    if (task.status === expected) return task;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Task ${id} did not reach ${expected}.`);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}
