import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReleaseConfig } from './release-policy.mjs';

const PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);
const packageJson = JSON.parse(
  await readFile(path.join(PROJECT_ROOT, 'package.json'), 'utf8')
);

export default buildReleaseConfig(packageJson.build, process.env);
