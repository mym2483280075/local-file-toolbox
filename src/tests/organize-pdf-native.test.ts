import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(
  join(process.cwd(), 'src/js/logic/organize-pdf-page.ts'),
  'utf8'
);

describe('Organize PDF native routing', () => {
  it('keeps ordered page indices and retains the pdf-lib fallback', () => {
    expect(source).toMatch(/processFiles\(\s*'pdf\.organize-pages'/);
    expect(source).toContain('pageCount: organizeState.totalPages');
    expect(source).toContain('pages: finalIndices.map((index) => index + 1)');
    expect(source).toContain('PDFDocument.create()');
  });
});
