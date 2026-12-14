export const LOCAL_PAGE_FILES = new Set([
  'toolbox.html',
  'office-to-pdf.html',
  'image-tools.html',
  'image-compress.html',
  'image-merge.html',
  'target-size-pdf.html',
  'submission-prepare.html',
]);

export const LOCAL_PAGE_SLUGS = new Set(
  [...LOCAL_PAGE_FILES].map((file) => file.replace(/\.html$/, ''))
);
