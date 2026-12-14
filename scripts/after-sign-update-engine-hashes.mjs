import { createHash } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export default async function afterSign(context) {
  const resourcesRoot = path.join(context.appOutDir, 'resources');
  const nativeRoot = path.join(resourcesRoot, 'native-service');
  const manifestPath = path.join(nativeRoot, 'engines.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  let changed = 0;

  for (const [engineName, engine] of Object.entries(manifest.engines)) {
    const platform = engine.platforms?.['win32-x64'];
    if (!platform?.executable) continue;
    const executablePath = path.join(
      nativeRoot,
      'engines',
      'win32-x64',
      engineName,
      platform.executable
    );
    const sha256 = createHash('sha256')
      .update(await readFile(executablePath))
      .digest('hex');
    if (platform.executableSha256 !== sha256) {
      platform.executableSha256 = sha256;
      changed += 1;
    }
  }

  const temporaryPath = `${manifestPath}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(manifest, null, 2)}\n`);
  await rename(temporaryPath, manifestPath);
  process.stdout.write(
    `Signed engine manifest refreshed: ${changed} executable hashes\n`
  );
}
