import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(
  join(process.cwd(), 'src/js/logic/extract-pages-page.ts'),
  'utf8'
);

describe('Extract Pages native routing', () => {
  it('preserves per-page ZIP output and retains the JSZip fallback', () => {
    expect(source).toMatch(/processFiles\(\s*'pdf\.extract-pages'/);
    expect(source).toContain('pages: pagesToExtract');
    expect(source).toContain('_extracted_pages.zip');
    expect(source).toContain('zip.generateAsync');
  });
});
