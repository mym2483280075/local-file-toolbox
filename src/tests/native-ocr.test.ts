import { describe, expect, it, vi } from 'vitest';
import { createNativeOcrRequest, extractPdfText } from '../js/utils/native-ocr';
import {
  NATIVE_LARGE_FILE_THRESHOLD_BYTES,
  type NativeEngineSession,
} from '../js/utils/native-engine-client';

const SESSION: NativeEngineSession = {
  baseUrl: 'http://127.0.0.1:54321',
  token: 'a'.repeat(43),
};

describe('native OCR selection', () => {
  it('uses native OCR for supported default settings on a large file', () => {
    expect(
      createNativeOcrRequest({
        file: { size: NATIVE_LARGE_FILE_THRESHOLD_BYTES },
        selectedLanguages: ['chi_sim', 'eng'],
        resolution: 3,
        binarize: false,
        embedFullFonts: false,
        whitelist: '',
        session: SESSION,
      })
    ).toEqual({
      operation: 'pdf.ocr',
      options: {
        language: 'chi_sim+eng',
        mode: 'skip',
        deskew: false,
        optimize: 1,
      },
    });
  });

  it.each([{ size: NATIVE_LARGE_FILE_THRESHOLD_BYTES - 1 }])(
    'keeps browser OCR for files below the native threshold',
    (file) => {
      expect(
        createNativeOcrRequest({
          file,
          selectedLanguages: ['eng'],
          resolution: 3,
          binarize: false,
          embedFullFonts: false,
          whitelist: '',
          session: SESSION,
        })
      ).toBeNull();
    }
  );

  it.each([
    { selectedLanguages: ['fra'] },
    { selectedLanguages: ['eng'], resolution: 2 },
    { selectedLanguages: ['eng'], binarize: true },
    { selectedLanguages: ['eng'], embedFullFonts: true },
    { selectedLanguages: ['eng'], whitelist: 'ABC123' },
  ])(
    'falls back when native OCR cannot preserve the selected options: %o',
    (override) => {
      expect(
        createNativeOcrRequest({
          file: { size: NATIVE_LARGE_FILE_THRESHOLD_BYTES },
          selectedLanguages: ['eng'],
          resolution: 3,
          binarize: false,
          embedFullFonts: false,
          whitelist: '',
          session: SESSION,
          ...override,
        })
      ).toBeNull();
    }
  );

  it('does not select native OCR without a session', () => {
    expect(
      createNativeOcrRequest({
        file: { size: NATIVE_LARGE_FILE_THRESHOLD_BYTES },
        selectedLanguages: ['eng'],
        resolution: 3,
        binarize: false,
        embedFullFonts: false,
        whitelist: '',
        session: null,
      })
    ).toBeNull();
  });
});

describe('extractPdfText', () => {
  it('extracts text from every page and cleans up PDF.js objects', async () => {
    const cleanup = vi.fn();
    const destroy = vi.fn();
    const getPage = vi.fn(async (pageNumber: number) => ({
      getTextContent: vi.fn(async () => ({
        items: [{ str: `page ${pageNumber}` }],
      })),
      cleanup,
    }));
    const loadDocument = vi.fn(() => ({
      promise: Promise.resolve({
        numPages: 2,
        getPage,
        destroy,
      }),
    }));

    const text = await extractPdfText(
      new Uint8Array([1, 2, 3]),
      loadDocument as never
    );

    expect(text).toBe('page 1\npage 2');
    expect(loadDocument).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]));
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});
