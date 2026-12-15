import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = JSON.parse(
  fs.readFileSync(path.join(root, 'config', 'b1-profile.json'), 'utf8')
);
const env = {
  ...process.env,
  HUSKY: '0',
  SIMPLE_MODE: 'true',
  B1_CORE_BUILD: 'true',
  ENABLE_TOOLS: profile.toolIds.join(','),
  ENABLE_HEIC: 'false',
  EXTERNAL_ENGINES: 'false',
  VITE_BRAND_NAME: '文件工具箱',
  VITE_DEFAULT_LANGUAGE: 'zh',
  VITE_TESSERACT_WORKER_URL: '/ocr/worker.min.js',
  VITE_TESSERACT_CORE_URL: '/ocr/tesseract-core-lstm.wasm.js',
  VITE_TESSERACT_LANG_URL: '/ocr/lang',
  VITE_TESSERACT_AVAILABLE_LANGUAGES: 'chi_sim,eng',
  VITE_OCR_FONT_BASE_URL: '/ocr/fonts',
};

function run(script, args) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    env,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

run(path.join(root, 'node_modules/typescript/bin/tsc'), []);
run(path.join(root, 'node_modules/vite/bin/vite.js'), ['build']);

const dist = path.join(root, 'dist');
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' blob: http://127.0.0.1:*",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-src 'self' blob:",
  "frame-ancestors 'self'",
  "form-action 'self'",
].join('; ');
const commonHeaderPairs = [
  ['Content-Security-Policy', csp],
  ['X-Frame-Options', 'SAMEORIGIN'],
  ['X-Content-Type-Options', 'nosniff'],
  ['X-XSS-Protection', '1; mode=block'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  [
    'Permissions-Policy',
    'geolocation=(), camera=(), microphone=(), payment=(), usb=(), interest-cohort=()',
  ],
  ['Cross-Origin-Opener-Policy', 'same-origin'],
  ['Cross-Origin-Embedder-Policy', 'credentialless'],
  ['Cross-Origin-Resource-Policy', 'cross-origin'],
];
fs.writeFileSync(
  path.join(dist, '_headers'),
  `/*\n${commonHeaderPairs
    .map(([name, value]) => `  ${name}: ${value}`)
    .join('\n')}\n`
);
fs.writeFileSync(
  path.join(root, 'security-headers.conf'),
  `${commonHeaderPairs
    .map(
      ([name, value]) =>
        `add_header ${name} "${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}" always;`
    )
    .join('\n')}\n`
);

const removeFromDist = [
  'CHANGELOG.md',
  'funding.json',
  'robots.txt',
  'sitemap.xml',
  'sRGB_IEC61966-2-1_no_black_scaling.icc',
  'pdfjs-annotation-viewer',
  'ocr/lang/chi_sim.traineddata',
  'ocr/lang/eng.traineddata',
];
for (const relative of removeFromDist) {
  fs.rmSync(path.join(dist, relative), { recursive: true, force: true });
}
for (const relative of fs.readdirSync(dist, { recursive: true })) {
  const fullPath = path.join(dist, relative);
  if (fs.statSync(fullPath).isFile() && relative.endsWith('.map')) {
    fs.rmSync(fullPath, { force: true });
  }
}

const required = [
  'index.html',
  'toolbox.html',
  'office-to-pdf.html',
  'image-tools.html',
  'image-compress.html',
  'image-merge.html',
  'target-size-pdf.html',
  'submission-prepare.html',
  'merge-pdf.html',
  'ocr-pdf.html',
  'coherentpdf.browser.min.js',
  'toolbox-tools.json',
];
const forbidden = [
  'pdf-to-word.html',
  'pdf-editor.html',
  'pdf-workflow.html',
  'hyper-compress.html',
  'pdf-to-pdfa.html',
  'compress-pdf.html',
  'pdfjs-annotation-viewer',
];

const missing = required.filter(
  (file) => !fs.existsSync(path.join(dist, file))
);
const included = forbidden.filter((file) =>
  fs.existsSync(path.join(dist, file))
);
if (missing.length > 0 || included.length > 0) {
  if (missing.length > 0)
    console.error(`Missing B1 pages: ${missing.join(', ')}`);
  if (included.length > 0) {
    console.error(
      `Excluded pages leaked into B1 build: ${included.join(', ')}`
    );
  }
  process.exit(1);
}

const leakedHyperCompress = fs
  .readdirSync(dist, { recursive: true })
  .some(
    (file) =>
      fs.statSync(path.join(dist, file)).isFile() &&
      /hyper-compress.*\.(wasm|js)$/i.test(file)
  );
if (leakedHyperCompress) {
  console.error('Excluded Hyper Compress assets leaked into B1 build');
  process.exit(1);
}

const ocrHashes = {
  'worker.min.js':
    '576B7DF7E3393E137E51849357C9ADB53FE7AC1BB69BFA06CF3D61520F182C6D',
  'tesseract-core-lstm.wasm.js':
    'EEF5F8B2F8E20E150680B20ADAEC4A60BABAFEE3ADBE8A94583C81FEE46E8680',
  'lang/chi_sim.traineddata.gz':
    '3A8FA873833E14B940F02B7DA65D1300FC09CC57C99BFE1FC55C1BA108C482B5',
  'lang/eng.traineddata.gz':
    '9BF11F95058D9DBFFB389E1D20DA36D8323E69FAAAABDF6D057513C3105590C8',
  'fonts/NotoSansCJKsc-Regular.otf':
    '2C76254F6FC379FDDFCE0A7E84FB5385BB135D3E399294F6EEB6680D0365B74B',
  'fonts/NotoSans-Regular.ttf':
    'B85C38ECEA8A7CFB39C24E395A4007474FA5A4FC864F6EE33309EB4948D232D5',
};
const checksumLines = [];
for (const [relative, expected] of Object.entries(ocrHashes)) {
  const file = path.join(dist, 'ocr', relative);
  if (!fs.existsSync(file)) {
    console.error(`Missing OCR asset: ${relative}`);
    process.exit(1);
  }
  const actual = createHash('sha256')
    .update(fs.readFileSync(file))
    .digest('hex')
    .toUpperCase();
  if (actual !== expected) {
    console.error(`OCR asset checksum mismatch: ${relative}`);
    process.exit(1);
  }
  checksumLines.push(`${actual}  ${relative}`);
}
fs.writeFileSync(
  path.join(dist, 'ocr', 'SHA256SUMS'),
  `${checksumLines.join('\n')}\n`
);

const bundledAssetHashes = {
  'coherentpdf.browser.min.js':
    '97851CB548B73CE1261991A2C0F8EFD22ADE1FED3502C868BC72DB01CB85EC44',
};
for (const [relative, expected] of Object.entries(bundledAssetHashes)) {
  const actual = createHash('sha256')
    .update(fs.readFileSync(path.join(dist, relative)))
    .digest('hex')
    .toUpperCase();
  if (actual !== expected) {
    console.error(`Bundled asset checksum mismatch: ${relative}`);
    process.exit(1);
  }
}

for (const file of ['LICENSE', 'SOURCE.md', 'THIRD_PARTY_NOTICES.md']) {
  fs.copyFileSync(path.join(root, file), path.join(dist, file));
}
fs.cpSync(path.join(root, 'LICENSES'), path.join(dist, 'LICENSES'), {
  recursive: true,
});

const files = fs
  .readdirSync(dist, { recursive: true })
  .filter((file) => fs.statSync(path.join(dist, file)).isFile());
const bytes = files.reduce(
  (total, file) => total + fs.statSync(path.join(dist, file)).size,
  0
);
console.log(
  `B1 build complete: ${files.length} files, ${(bytes / 1024 / 1024).toFixed(1)} MB`
);
