/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_TESSERACT_WORKER_URL?: string;
  readonly VITE_TESSERACT_CORE_URL?: string;
  readonly VITE_TESSERACT_LANG_URL?: string;
  readonly VITE_TESSERACT_AVAILABLE_LANGUAGES?: string;
  readonly VITE_OCR_FONT_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare const __SIMPLE_MODE__: boolean;
declare const __DISABLE_GITHUB_STARS__: boolean;
declare const __DISABLED_TOOLS__: string[];
declare const __ENABLED_TOOLS__: string[];
declare const __HEIC_ENABLED__: boolean;
declare const __EXTERNAL_ENGINES_ENABLED__: boolean;
declare const __DEFAULT_LANGUAGE__: string;
declare const __ENGINE_VERSION__: string;

interface Window {
  __LOCAL_FILE_TOOLBOX_ENGINE__?: unknown;
  __LFT_NATIVE_IMAGE__?: import('./js/utils/native-image-bridge').NativeImageBridge;
}
