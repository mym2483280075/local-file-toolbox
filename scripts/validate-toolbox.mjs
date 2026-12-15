import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(root, 'public', 'toolbox-tools.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const profile = JSON.parse(
  fs.readFileSync(path.join(root, 'config', 'b1-profile.json'), 'utf8')
);
const pageKeys = new Set(profile.pageKeys);
const toolIds = new Set(profile.toolIds);
const toolboxOnlyIds = new Set(profile.toolboxOnlyIds);
const errors = [];
const ids = new Set();

for (const [name, values] of [
  ['toolIds', profile.toolIds],
  ['toolboxOnlyIds', profile.toolboxOnlyIds],
  ['pageKeys', profile.pageKeys],
]) {
  if (!Array.isArray(values)) {
    errors.push(`B1 profile ${name} must be an array`);
    continue;
  }
  if (new Set(values).size !== values.length) {
    errors.push(`B1 profile ${name} contains duplicates`);
  }
}

if (manifest.schemaVersion !== 1) {
  errors.push(`Unsupported schemaVersion: ${manifest.schemaVersion}`);
}
if (!Array.isArray(manifest.tools) || manifest.tools.length === 0) {
  errors.push('tools must be a non-empty array');
}

for (const tool of manifest.tools ?? []) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(tool.id ?? '')) {
    errors.push(`Invalid tool id: ${tool.id}`);
  } else if (ids.has(tool.id)) {
    errors.push(`Duplicate tool id: ${tool.id}`);
  } else {
    ids.add(tool.id);
  }

  if (!tool.title || !tool.description) {
    errors.push(`${tool.id}: title and description are required`);
  }
  if (tool.apiVersion !== 1) {
    errors.push(`${tool.id}: unsupported apiVersion ${tool.apiVersion}`);
  }
  if (!['ready', 'partial'].includes(tool.offline)) {
    errors.push(`${tool.id}: unsupported offline value ${tool.offline}`);
  }
  if (!tool.source?.project || !tool.source?.creator || !tool.source?.license) {
    errors.push(`${tool.id}: source project, creator and license are required`);
  }

  const url = new URL(tool.url ?? '', 'http://localhost');
  if (!tool.url?.startsWith('/') || url.origin !== 'http://localhost') {
    errors.push(`${tool.id}: url must be an absolute site path`);
    continue;
  }

  const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  if (!path.extname(relative)) {
    errors.push(`${tool.id}: url must include a file extension`);
    continue;
  }

  const candidates = [
    path.join(root, relative),
    path.join(root, 'src', 'pages', relative),
  ];
  if (!candidates.some((candidate) => fs.existsSync(candidate))) {
    errors.push(`${tool.id}: target page not found for ${tool.url}`);
  }

  const pageKey =
    path.basename(relative, path.extname(relative)) === 'index'
      ? 'main'
      : path.basename(relative, path.extname(relative));
  if (!pageKeys.has(pageKey)) {
    errors.push(`${tool.id}: target page ${pageKey} is not enabled in B1`);
  }
  if (!toolIds.has(pageKey) && !toolboxOnlyIds.has(tool.id)) {
    errors.push(`${tool.id}: tool is not enabled in B1`);
  }
}

if (errors.length > 0) {
  console.error(errors.map((error) => `- ${error}`).join('\n'));
  process.exit(1);
}

console.log(`Toolbox manifest valid: ${manifest.tools.length} tools`);
