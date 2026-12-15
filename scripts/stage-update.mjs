import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withStagingPercentage } from '../desktop/release-policy.mjs';

const PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);
const args = process.argv.slice(2);
const updateChannel = process.env.LFT_UPDATE_CHANNEL?.trim() || 'latest';
if (!/^[a-z0-9][a-z0-9._-]*$/i.test(updateChannel)) {
  throw new Error('LFT_UPDATE_CHANNEL contains unsupported characters.');
}
const file = path.resolve(
  argumentValue('--file') ??
    path.join(PROJECT_ROOT, 'release', `${updateChannel}.yml`)
);
const percentageText = argumentValue('--percentage');
const percentage = Number(percentageText);
if (!percentageText || !Number.isInteger(percentage)) {
  throw new Error(
    'Usage: node scripts/stage-update.mjs --percentage <0-100> [--file latest.yml] [--write]'
  );
}

const latestYaml = await readFile(file, 'utf8');
const staged = withStagingPercentage(latestYaml, percentage);
if (args.includes('--write')) {
  await writeFile(file, staged);
  process.stdout.write(`Staged ${percentage}% rollout in ${file}\n`);
} else {
  process.stdout.write(staged);
}

function argumentValue(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : null;
}
