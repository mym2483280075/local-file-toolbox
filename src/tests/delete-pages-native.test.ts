import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(
  join(process.cwd(), 'src/js/logic/delete-pages-page.ts'),
  'utf8'
);

describe('Delete Pages native routing', () => {
  it('sends validated page counts to native and retains the pdf-lib fallback', () => {
    expect(source).toMatch(/processFiles\(\s*'pdf\.delete-pages'/);
    expect(source).toContain('pageCount: deleteState.totalPages');
    expect(source).toContain(
      'pagesToDelete: Array.from(deleteState.pagesToDelete)'
    );
    expect(source).toContain('deletePdfPages(');
  });
});
