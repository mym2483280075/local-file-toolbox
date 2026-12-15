import { copyFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const engine = process.argv[2];
const args = process.argv.slice(3);
const SAMPLE_PDF = fileURLToPath(
  new URL('../../src/tests/fixtures/sample.pdf', import.meta.url)
);
const FAKE_JPEG =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD6pooooA//2Q==';
const FAKE_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFUlEQVR4nGP8z8DQwMDAwMAEIkAYABglAYOd/VRoAAAAAElFTkSuQmCC';

if (engine === 'qpdf' && args.includes('--version')) {
  process.stdout.write('qpdf version 12.4.3\n');
  process.exit(0);
}

if (engine === 'pdfcpu' && args.includes('version')) {
  process.stdout.write('version: 0.16.4\n');
  process.exit(0);
}

if (engine === 'libvips' && args.includes('--version')) {
  process.stdout.write('vips-8.19.0\n');
  process.exit(0);
}

if (engine === 'opencv' && args.includes('--version')) {
  process.stdout.write('5.1.0\n');
  process.exit(0);
}

if (engine === 'pikepdf' && args.includes('--version')) {
  process.stdout.write('10.18.4\n');
  process.exit(0);
}

if (engine === 'ocrmypdf' && args.includes('--version')) {
  process.stdout.write('17.15.1\n');
  process.exit(0);
}

if (engine === 'tesseract' && args.includes('--version')) {
  process.stdout.write('tesseract 5.5.3\n');
  process.exit(0);
}

if (engine === 'opencv') {
  const absolutePaths = args.filter((value) => path.isAbsolute(value));
  if (absolutePaths.length < 2) fail('Missing OpenCV input/output paths.');
  const outputPath = absolutePaths.at(-1);
  if (args.includes('to-pdf-a4') || outputPath.toLowerCase().endsWith('.pdf')) {
    await copyFile(SAMPLE_PDF, outputPath);
    const cropEnabled = args.includes('--crop');
    const perspectiveEnabled = args.includes('--perspective');
    const shadowRemovalEnabled = args.includes('--remove-shadow');
    const dpiIndex = args.indexOf('--dpi');
    const dpi = Number(args[dpiIndex + 1] ?? 200);
    const widthIndex = args.indexOf('--page-width-mm');
    const heightIndex = args.indexOf('--page-height-mm');
    const marginIndex = args.indexOf('--margin-mm');
    const pageWidthMm = Number(args[widthIndex + 1] ?? 210);
    const pageHeightMm = Number(args[heightIndex + 1] ?? 297);
    const marginMm = Number(args[marginIndex + 1] ?? 10);
    const pageWidth = Math.round((pageWidthMm / 25.4) * dpi);
    const pageHeight = Math.round((pageHeightMm / 25.4) * dpi);
    const cropMethod = perspectiveEnabled
      ? 'perspective'
      : cropEnabled
        ? 'crop'
        : null;
    process.stdout.write(
      `${JSON.stringify({
        mode: 'to-pdf-a4',
        detectedAngle: 0,
        appliedAngle: 0,
        corrected: false,
        cropEnabled,
        cropApplied: cropMethod !== null,
        cropMethod,
        perspectiveEnabled,
        perspectiveApplied: perspectiveEnabled,
        documentAreaRatio: cropEnabled ? 0.62 : 0,
        shadowRemovalEnabled,
        shadowRemoved: shadowRemovalEnabled,
        shadowVariation: shadowRemovalEnabled ? 37.5 : 0,
        dpi,
        pageWidthMm,
        pageHeightMm,
        marginMm,
        pageWidth,
        pageHeight,
        imageWidth: 1000,
        imageHeight: 1000,
        warnings: [],
      })}\n`
    );
    process.exit(0);
  }
  const isPng = outputPath.toLowerCase().endsWith('.png');
  await writeFile(
    outputPath,
    Buffer.from(isPng ? FAKE_PNG : FAKE_JPEG, 'base64')
  );
  process.stdout.write(
    '{"detectedAngle":7,"appliedAngle":-7,"corrected":true,"width":2,"height":2}\n'
  );
  process.exit(0);
}

if (engine === 'ocrmypdf' && args.includes('inspect-text')) {
  process.stdout.write(
    `${JSON.stringify({
      schemaVersion: 1,
      pageCount: 2,
      kind: 'preserve',
      preserveReasons: ['text'],
      digitalPageCount: 2,
      textCharCount: 2400,
      textCharCounts: [1200, 1200],
      annotationCount: 0,
      attachmentCount: 0,
      hasAcroForm: false,
      hasStructureTree: false,
      outlineCount: 0,
      minDigitalPageChars: 8,
    })}\n`
  );
  process.exit(0);
}

if (engine === 'ocrmypdf' && args.includes('render-pages')) {
  const absolutePaths = args.filter((value) => path.isAbsolute(value));
  if (absolutePaths.length < 2) {
    fail('Missing OCRmyPDF PDF renderer input/output paths.');
  }
  const outputPath = absolutePaths.at(-1);
  const dpiIndex = args.indexOf('--dpi');
  const dpi = Number(args[dpiIndex + 1] ?? 200);
  const page = Buffer.from(FAKE_PNG, 'base64');
  const archive = new JSZip();
  archive.file('page-0001.png', page);
  archive.file('page-0002.png', page);
  await writeFile(
    outputPath,
    await archive.generateAsync({ type: 'nodebuffer' })
  );
  process.stdout.write(
    `${JSON.stringify({
      schemaVersion: 1,
      mode: 'render-pages',
      pageCount: 2,
      dpi,
      pages: [
        { page: 1, width: 2, height: 2 },
        { page: 2, width: 2, height: 2 },
      ],
    })}\n`
  );
  process.exit(0);
}

if (engine === 'pikepdf' || engine === 'ocrmypdf') {
  const absolutePaths = args.filter((value) => path.isAbsolute(value));
  if (absolutePaths.length < 2) fail(`Missing ${engine} input/output paths.`);
  await copyFile(absolutePaths.at(-2), absolutePaths.at(-1));
  process.stdout.write(`fake ${engine} output written\n`);
  process.exit(0);
}

if (engine === 'libvips') {
  const actionIndex = args.indexOf('thumbnail');
  if (actionIndex < 0) fail('Missing libvips thumbnail action.');
  const outputTarget = args[actionIndex + 2];
  if (!outputTarget) fail('Missing libvips output path.');
  const outputPath = outputTarget.replace(/\[.*\]$/, '');
  await writeFile(outputPath, Buffer.from(FAKE_JPEG, 'base64'));
  process.stdout.write('fake libvips output written\n');
  process.exit(0);
}

if (engine === 'qpdf') {
  const checkIndex = args.indexOf('--check');
  if (checkIndex >= 0) {
    process.stdout.write(`checking ${args[checkIndex + 1]}\nPDF is valid\n`);
    process.exit(0);
  }

  if (args.includes('--show-npages')) {
    const inputPath = args[args.indexOf('--show-npages') + 1] ?? '';
    process.stdout.write(
      `${path.basename(inputPath).startsWith('oversized-') ? 2001 : 2}\n`
    );
    process.exit(0);
  }

  if (args.includes('--json') && args.includes('--json-key=outlines')) {
    const inputPath = args.at(-1) ?? '';
    const outlines = path.basename(inputPath).startsWith('invalid-bookmarks-')
      ? [
          {
            destpageposfrom1: 3,
            kids: [{ destpageposfrom1: 99 }],
          },
        ]
      : [];
    process.stdout.write(`${JSON.stringify({ outlines })}\n`);
    process.exit(0);
  }

  const splitIndex = args.indexOf('--split-pages=1');
  if (splitIndex >= 0) {
    const pagesIndex = args.indexOf('--pages');
    const inputPath = args[pagesIndex + 1];
    const pageSpec = args[pagesIndex + 2];
    const outputPath = args.at(-1);
    if (!inputPath || !pageSpec || !outputPath) {
      fail('Missing qpdf split paths.');
    }
    const pageCount = expandPageSpec(pageSpec).length;
    const outputBase = outputPath.replace(/\.pdf$/i, '');
    for (let index = 1; index <= pageCount; index += 1) {
      await copyFile(inputPath, `${outputBase}-${index}.pdf`);
    }
    process.exit(0);
  }

  const separator = args.indexOf('--');
  if (separator >= 0 && args.includes('--empty')) {
    const pagesIndex = args.indexOf('--pages');
    const firstInput = args[pagesIndex + 1];
    const outputPath = args.at(-1);
    if (!firstInput || !outputPath) fail('Missing qpdf merge paths.');
    await copyFile(firstInput, outputPath);
    process.exit(0);
  }

  const inputPath = args.find(
    (value, index) =>
      path.isAbsolute(value) &&
      index < args.length - 1 &&
      !value.startsWith('-')
  );
  const outputPath = args.at(-1);
  if (!inputPath || !outputPath) fail('Missing qpdf input/output paths.');
  if (path.basename(inputPath).startsWith('slow-')) {
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
  await copyFile(inputPath, outputPath);
  process.stdout.write('fake qpdf output written\n');
  process.exit(0);
}

if (engine === 'pdfcpu') {
  if (args.includes('validate')) {
    process.stdout.write('validation ok\n');
    process.exit(0);
  }
  if (args.includes('optimize')) {
    const absolutePaths = args.filter((value) => path.isAbsolute(value));
    if (absolutePaths.length < 2) fail('Missing pdfcpu input/output paths.');
    await copyFile(absolutePaths.at(-2), absolutePaths.at(-1));
    process.stdout.write('fake pdfcpu optimization written\n');
    process.exit(0);
  }
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function expandPageSpec(spec) {
  return spec.split(',').flatMap((part) => {
    const bounds = part.split('-').map(Number);
    const start = bounds[0];
    const end = bounds[1] ?? start;
    return Array.from({ length: end - start + 1 }, (_, index) => start + index);
  });
}

fail(`Unsupported fake engine invocation: ${engine} ${args.join(' ')}`);
