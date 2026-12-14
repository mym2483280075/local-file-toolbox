import { getPDFDocument } from './helpers.js';
import {
  NativeEngineClient,
  shouldUseNativeEngine,
  type NativeEngineSession,
} from './native-engine-client.js';

const SUPPORTED_NATIVE_LANGUAGES = new Set(['eng', 'chi_sim']);
const DEFAULT_NATIVE_RESOLUTION = 3;

export interface NativeOcrRequest {
  operation: 'pdf.ocr';
  options: {
    language: string;
    mode: 'skip';
    deskew: false;
    optimize: 1;
  };
}

export interface NativeOcrResult {
  pdfBytes: Uint8Array;
  fullText: string;
}

export function createNativeOcrRequest({
  file,
  selectedLanguages,
  resolution,
  binarize,
  embedFullFonts,
  whitelist,
  session,
}: {
  file: Pick<File, 'size'>;
  selectedLanguages: string[];
  resolution: number;
  binarize: boolean;
  embedFullFonts: boolean;
  whitelist: string;
  session: NativeEngineSession | null;
}): NativeOcrRequest | null {
  if (
    !session ||
    !shouldUseNativeEngine(file, session) ||
    selectedLanguages.length === 0 ||
    selectedLanguages.some(
      (language) => !SUPPORTED_NATIVE_LANGUAGES.has(language)
    ) ||
    resolution !== DEFAULT_NATIVE_RESOLUTION ||
    binarize ||
    embedFullFonts ||
    whitelist.trim() !== ''
  ) {
    return null;
  }

  return {
    operation: 'pdf.ocr',
    options: {
      language: selectedLanguages.join('+'),
      mode: 'skip',
      deskew: false,
      optimize: 1,
    },
  };
}

export async function runNativeOcr(
  session: NativeEngineSession,
  file: File,
  request: NativeOcrRequest
): Promise<NativeOcrResult> {
  const result = await new NativeEngineClient(session).processFiles(
    request.operation,
    [file],
    {
      outputName: `ocr-${file.name}`,
      options: request.options,
    }
  );
  if (result.type !== 'file') {
    throw new Error('Native OCR did not return a PDF file.');
  }

  const pdfBytes = new Uint8Array(await result.blob.arrayBuffer());
  return {
    pdfBytes,
    fullText: await extractPdfText(pdfBytes),
  };
}

export async function extractPdfText(
  pdfBytes: Uint8Array,
  loadDocument = getPDFDocument
): Promise<string> {
  const loadingTask = loadDocument(new Uint8Array(pdfBytes));
  const pdf = await loadingTask.promise;
  const pages: string[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        pages.push(
          content.items.map((item) => ('str' in item ? item.str : '')).join(' ')
        );
      } finally {
        page.cleanup();
      }
    }
  } finally {
    pdf.destroy();
  }
  return pages.join('\n');
}
