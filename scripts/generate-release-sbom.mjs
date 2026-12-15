import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(SCRIPT_DIR, '..');
const OUTPUT_DIR = path.resolve(
  process.env.LFT_SBOM_OUTPUT_DIR ?? path.join(PROJECT_ROOT, 'release', 'sbom')
);
const MAX_BUFFER = 64 * 1024 * 1024;

const packageJson = await readJson(path.join(PROJECT_ROOT, 'package.json'));
const engineManifest = await readJson(
  path.join(PROJECT_ROOT, 'native-service', 'engines.json')
);
const npmSbom = generateNpmSbom();
const sourceDate = resolveSourceDate();
const productRef = `pkg:generic/local-file-toolbox@${packageJson.version}?arch=x64&os=windows`;
const npmRootRef = npmSbom.metadata?.component?.['bom-ref'];
const platformKey = 'win32-x64';
const runtimeRefs = [];
const extraComponents = [];

const electronExe = path.join(
  PROJECT_ROOT,
  'node_modules',
  'electron',
  'dist',
  'electron.exe'
);
const sandboxLauncher = path.join(
  PROJECT_ROOT,
  'native-service',
  'sandbox',
  'bin',
  'AppContainerLauncher.exe'
);
const electronPackage = await readJson(
  path.join(PROJECT_ROOT, 'node_modules', 'electron', 'package.json')
);
const electronRef = `pkg:generic/electron@${electronPackage.version}?arch=x64&os=windows`;
const electronHashes = existsSync(electronExe)
  ? [{ alg: 'SHA-256', content: await sha256File(electronExe) }]
  : [];
runtimeRefs.push(electronRef);
extraComponents.push({
  'bom-ref': electronRef,
  type: 'application',
  name: 'Electron',
  version: electronPackage.version,
  scope: 'required',
  hashes: electronHashes,
  licenses: [{ license: { id: 'MIT' } }],
  externalReferences: [
    { type: 'website', url: 'https://www.electronjs.org/' },
    {
      type: 'license',
      url: 'https://github.com/electron/electron/blob/main/LICENSE',
    },
  ],
  properties: [
    {
      name: 'lft:platform',
      value: platformKey,
    },
    {
      name: 'lft:hash-source',
      value:
        electronHashes.length > 0
          ? 'electron-distribution-executable'
          : 'unavailable',
    },
  ],
});

if (existsSync(sandboxLauncher)) {
  const sandboxRef =
    'pkg:generic/local-file-toolbox-appcontainer-launcher@1?arch=x64&os=windows';
  runtimeRefs.push(sandboxRef);
  extraComponents.push({
    'bom-ref': sandboxRef,
    type: 'application',
    name: 'Local File Toolbox AppContainer launcher',
    version: '1',
    scope: 'required',
    hashes: [{ alg: 'SHA-256', content: await sha256File(sandboxLauncher) }],
    licenses: [{ license: { id: packageJson.license } }],
    properties: [
      { name: 'lft:platform', value: platformKey },
      {
        name: 'lft:network-sandbox',
        value: 'windows-appcontainer-no-capabilities',
      },
    ],
  });
}

const pythonComponents = new Map();
const tessdataComponents = new Map();
for (const [engineName, engine] of Object.entries(engineManifest.engines)) {
  const platform = engine.platforms?.[platformKey];
  if (!platform) continue;
  const engineRef = `pkg:generic/${encodeURIComponent(engineName)}@${engine.version}?arch=x64&os=windows`;
  runtimeRefs.push(engineRef);
  extraComponents.push({
    'bom-ref': engineRef,
    type: 'application',
    name: engineName,
    version: engine.version,
    scope: 'required',
    hashes: [{ alg: 'SHA-256', content: platform.executableSha256 }],
    licenses: licenseEntries(engine.license),
    externalReferences: [
      { type: 'vcs', url: engine.source },
      { type: 'distribution', url: platform.archiveUrl },
    ],
    properties: [
      { name: 'lft:platform', value: platformKey },
      { name: 'lft:executable', value: platform.executable },
      { name: 'lft:hash-source', value: 'engines.json' },
      {
        name: 'lft:network-access',
        value: engine.networkAccess ?? 'none',
      },
      {
        name: 'lft:dependencies',
        value: (engine.dependencies ?? []).join(',') || 'none',
      },
    ],
  });

  if (platform.installer === 'embedded-python') {
    const pythonRef = `pkg:generic/python@${platform.pythonVersion}?arch=x64&os=windows`;
    if (!pythonComponents.has(pythonRef)) {
      pythonComponents.set(pythonRef, {
        'bom-ref': pythonRef,
        type: 'framework',
        name: 'Python embeddable runtime',
        version: platform.pythonVersion,
        scope: 'required',
        hashes: [{ alg: 'SHA-256', content: platform.archiveSha256 }],
        licenses: [{ license: { id: 'PSF-2.0' } }],
        externalReferences: [
          { type: 'website', url: 'https://www.python.org/' },
          { type: 'distribution', url: platform.archiveUrl },
        ],
        properties: [
          { name: 'lft:platform', value: platformKey },
          {
            name: 'lft:usage',
            value: 'managed-private-runtime',
          },
        ],
      });
    }
    runtimeRefs.push(pythonRef);
  }

  for (const language of platform.languageAssets ?? []) {
    const modelName = path.basename(language.destination, '.traineddata');
    const modelRef = `pkg:generic/tessdata_${modelName}@${engine.version}`;
    if (!tessdataComponents.has(modelRef)) {
      tessdataComponents.set(modelRef, {
        'bom-ref': modelRef,
        type: 'data',
        name: `Tesseract ${modelName} language data`,
        version: engine.version,
        scope: 'required',
        hashes: [{ alg: 'SHA-256', content: language.uncompressedSha256 }],
        licenses: [{ license: { id: 'Apache-2.0' } }],
        externalReferences: [
          {
            type: 'distribution',
            url: 'https://github.com/tesseract-ocr/tessdata_fast',
          },
        ],
        properties: [
          { name: 'lft:source-file', value: language.source },
          { name: 'lft:platform', value: platformKey },
        ],
      });
    }
    runtimeRefs.push(modelRef);
  }
}

extraComponents.push(
  ...pythonComponents.values(),
  ...tessdataComponents.values()
);

const allComponents = deduplicateByRef(
  [...(npmSbom.components ?? []), ...extraComponents].filter(
    (component) => component['bom-ref'] !== productRef
  )
);
const dependencyMap = new Map(
  (npmSbom.dependencies ?? []).map((entry) => [entry.ref, entry])
);
dependencyMap.set(productRef, {
  ref: productRef,
  dependsOn: [...new Set([npmRootRef, ...runtimeRefs].filter(Boolean))],
});
for (const component of extraComponents) {
  if (!dependencyMap.has(component['bom-ref'])) {
    dependencyMap.set(component['bom-ref'], {
      ref: component['bom-ref'],
      dependsOn: [],
    });
  }
}

const output = {
  $schema: 'http://cyclonedx.org/schema/bom-1.5.schema.json',
  bomFormat: 'CycloneDX',
  specVersion: '1.5',
  serialNumber: deterministicSerial(
    `${packageJson.name}@${packageJson.version}:${sourceDate}`
  ),
  version: 1,
  metadata: {
    timestamp: sourceDate,
    tools: [
      {
        vendor: 'npm',
        name: 'npm sbom',
        version: process.env.npm_config_user_agent?.match(/npm\/([^\s]+)/)?.[1],
      },
      {
        vendor: 'local-file-toolbox',
        name: 'generate-release-sbom',
        version: '1',
      },
    ],
    component: {
      'bom-ref': productRef,
      type: 'application',
      name: packageJson.name,
      version: packageJson.version,
      description: packageJson.description,
      author: packageJson.author,
      scope: 'required',
      purl: productRef,
      licenses: [{ license: { id: packageJson.license } }],
      externalReferences: [
        {
          type: 'vcs',
          url: 'https://github.com/alam00000/bentopdf',
        },
      ],
      properties: [
        { name: 'lft:platform', value: platformKey },
        { name: 'lft:packaging', value: 'NSIS' },
      ],
    },
  },
  components: allComponents,
  dependencies: [...dependencyMap.values()].sort((a, b) =>
    a.ref.localeCompare(b.ref)
  ),
};

await mkdir(OUTPUT_DIR, { recursive: true });
const baseName = `${packageJson.name}-${packageJson.version}`;
const npmOutputPath = path.join(OUTPUT_DIR, `${baseName}-npm.cdx.json`);
const fullOutputPath = path.join(OUTPUT_DIR, `${baseName}.cdx.json`);
await writeFile(npmOutputPath, `${JSON.stringify(npmSbom, null, 2)}\n`);
await writeFile(fullOutputPath, `${JSON.stringify(output, null, 2)}\n`);

process.stdout.write(
  [
    `SBOM complete: ${allComponents.length} components`,
    `- ${path.relative(PROJECT_ROOT, fullOutputPath)}`,
    `- ${path.relative(PROJECT_ROOT, npmOutputPath)}`,
  ].join('\n') + '\n'
);

function generateNpmSbom() {
  const args = [
    'sbom',
    '--omit=dev',
    '--sbom-format=cyclonedx',
    '--package-lock-only',
  ];
  const npmCli = process.env.npm_execpath;
  let result;
  if (npmCli) {
    result = spawnSync(process.execPath, [npmCli, ...args], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      maxBuffer: MAX_BUFFER,
    });
  } else if (process.platform === 'win32') {
    result = spawnSync(
      process.env.ComSpec || 'cmd.exe',
      ['/d', '/s', '/c', ['npm.cmd', ...args].join(' ')],
      {
        cwd: PROJECT_ROOT,
        encoding: 'utf8',
        maxBuffer: MAX_BUFFER,
      }
    );
  } else {
    result = spawnSync('npm', args, {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      maxBuffer: MAX_BUFFER,
    });
  }
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`npm sbom failed: ${result.stderr || result.stdout}`);
  }
  return JSON.parse(result.stdout);
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'));
}

async function sha256File(filePath) {
  return createHash('sha256')
    .update(await readFile(filePath))
    .digest('hex');
}

function licenseEntries(expression) {
  if (expression?.startsWith('LGPL-')) {
    return [{ expression }];
  }
  return [{ license: { id: expression } }];
}

function deduplicateByRef(components) {
  const seen = new Set();
  return components.filter((component) => {
    const ref = component['bom-ref'];
    if (!ref || seen.has(ref)) return false;
    seen.add(ref);
    return true;
  });
}

function resolveSourceDate() {
  const epoch = Number(process.env.SOURCE_DATE_EPOCH);
  return Number.isFinite(epoch) && epoch > 0
    ? new Date(epoch * 1000).toISOString()
    : new Date().toISOString();
}

function deterministicSerial(seed) {
  const hash = createHash('sha256').update(seed).digest('hex');
  const uuid = [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `4${hash.slice(13, 16)}`,
    `a${hash.slice(17, 20)}`,
    hash.slice(20, 32),
  ].join('-');
  return `urn:uuid:${uuid}`;
}
