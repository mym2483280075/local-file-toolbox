import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(
  join(process.cwd(), 'src/js/logic/remove-metadata-page.ts'),
  'utf8'
);

describe('Remove Metadata native routing', () => {
  it('uses pikepdf for large files and retains the pdf-lib fallback', () => {
    expect(source).toMatch(/processFiles\(\s*'pdf\.remove-metadata'/);
    expect(source).toContain('pageState.file = result.file');
    expect(source).toContain('removeMetadataFromDoc(pdfDoc)');
  });
});
