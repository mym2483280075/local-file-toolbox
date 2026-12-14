import type { AppConfig } from '@/types';

const RENAMED_TOOL_IDS: Record<string, string> = {
  'decrypt-pdf': 'unlock-pdf',
  'encrypt-pdf': 'protect-pdf',
  'pdf-to-docx': 'pdf-to-word',
};

function normalizeToolId(toolId: string): string {
  return RENAMED_TOOL_IDS[toolId] ?? toolId;
}

const disabledToolsSet = new Set<string>(
  __DISABLED_TOOLS__.map(normalizeToolId)
);
const enabledToolsSet = new Set<string>(
  __ENABLED_TOOLS__.map(normalizeToolId)
);
let runtimeConfigLoaded = false;
let editorDisabledCategories: string[] = [];

export async function loadRuntimeConfig(): Promise<void> {
  if (runtimeConfigLoaded) return;
  runtimeConfigLoaded = true;

  try {
    const response = await fetch(`${import.meta.env.BASE_URL}config.json`, {
      cache: 'no-cache',
    });
    if (!response.ok) return;

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('application/json')) {
      return;
    }

    const config: AppConfig = await response.json();
    if (Array.isArray(config.disabledTools)) {
      for (const toolId of config.disabledTools) {
        if (typeof toolId === 'string') {
          disabledToolsSet.add(normalizeToolId(toolId));
        }
      }
    }
    if (Array.isArray(config.editorDisabledCategories)) {
      editorDisabledCategories = config.editorDisabledCategories.filter(
        (c): c is string => typeof c === 'string'
      );
    }
  } catch (err) {
    console.warn('[LOAD_RUNTIME_CONFIG] Skipped runtime config:', err);
  }
}

export function isToolDisabled(toolId: string): boolean {
  const normalizedId = normalizeToolId(toolId);
  if (disabledToolsSet.has(normalizedId)) return true;
  if (enabledToolsSet.size > 0) return !enabledToolsSet.has(normalizedId);
  return false;
}

export function getToolIdFromPath(): string | null {
  const path = window.location.pathname;
  const withExt = path.match(/\/([^/]+)\.html$/);
  if (withExt) return withExt[1] === 'index' ? null : withExt[1];
  const withoutExt = path.match(/\/([^/]+)\/?$/);
  const pageId = withoutExt?.[1] ?? null;
  return pageId === 'index' ? null : pageId;
}

export function getEditorDisabledCategories(): string[] {
  return editorDisabledCategories;
}

export function isCurrentPageDisabled(): boolean {
  if (document.getElementById('tool-grid')) return false;
  const toolId = getToolIdFromPath();
  if (!toolId) return false;
  return isToolDisabled(toolId);
}
