import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(
  join(process.cwd(), 'src/js/logic/split-pdf-page.ts'),
  'utf8'
);

describe('Split PDF native routing', () => {
  it('uses native only for combined single-PDF split results', () => {
    expect(source).toContain('!outputGroups &&');
    expect(source).toMatch(/processFiles\(\s*'pdf\.organize-pages'/);
    expect(source).toContain('pages: uniqueIndices.map((index) => index + 1)');
    expect(source).toContain('extractPages(uniqueIndices)');
  });

  it('sends multi-group output through the native ZIP task', () => {
    expect(source).toMatch(/processFiles\(\s*'pdf\.split-groups'/);
    expect(source).toContain("outputName: 'split-pages.zip'");
    expect(source).toContain('uniqueZipName(groupFilename(group), usedNames)');
  });

  it('routes bookmarks and N-page groups through native ZIP tasks', () => {
    expect(source).toMatch(/processFiles\(\s*'pdf\.split-bookmarks'/);
    expect(source).toContain("outputName: 'split-by-bookmarks.zip'");
    expect(source).toContain("outputName: 'split-n-times.zip'");
  });
});
