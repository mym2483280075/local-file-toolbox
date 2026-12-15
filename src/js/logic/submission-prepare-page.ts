import { PDFDocument } from 'pdf-lib';
import { downloadFile, formatBytes } from '../utils/helpers.js';
import { trText } from '../i18n/i18n.js';
import {
  NativeEngineClient,
  readNativeEngineSession,
  type NativeEngineCapabilities,
  type NativeEngineProgress,
} from '../utils/native-engine-client.js';

interface SubmissionReport {
  inputCount: number;
  pdfInputCount: number;
  imageInputCount: number;
  pageCount: number;
  outputBytes: number;
  paper: string;
  paperWidthMm: number;
  paperHeightMm: number;
  dpi: number;
  deskewEnabled: boolean;
  cropEnabled: boolean;
  perspectiveEnabled: boolean;
  shadowRemovalEnabled: boolean;
  pdfNormalizationEnabled: boolean;
  ocrEnabled: boolean;
  metadataRemoved: boolean;
  rasterPageCount: number;
  normalizedPdfPageCount: number;
  pdfNormalizedCount: number;
  pdfPreservedCount: number;
  targetBytes: number;
  targetMet: boolean;
  targetCompressionAttempted: boolean;
  targetCompressionMethods: string[];
  targetInitialBytes: number;
  targetReason: string;
  cropAppliedCount: number;
  perspectiveAppliedCount: number;
  shadowRemovedCount: number;
  pdfs: Array<{
    name: string;
    action: 'normalized-scan' | 'preserved-text' | 'preserved-structure';
    warnings: Array<{ code: string; message: string }>;
  }>;
  warnings: Array<{ code: string; message: string }>;
  images: Array<{
    name: string;
    sourceType: 'image' | 'pdf-page';
    detectedAngle: number;
    corrected: boolean;
    cropApplied: boolean;
    perspectiveApplied: boolean;
    shadowRemoved: boolean;
    warnings: Array<{ code: string; message: string }>;
  }>;
}

interface PreparedResult {
  blob: Blob;
  filename: string;
  report: SubmissionReport;
}

const MAX_FILES = 100;
const SUPPORTED_EXTENSIONS = new Set(['pdf', 'jpg', 'jpeg', 'png', 'webp']);
const RESERVED_WINDOWS_NAME =
  /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const UTF8_ENCODER = new TextEncoder();
const PAPER_PRESETS: Record<string, { width: number; height: number }> = {
  a4: { width: 210, height: 297 },
  'a4-landscape': { width: 297, height: 210 },
  letter: { width: 215.9, height: 279.4 },
  'letter-landscape': { width: 279.4, height: 215.9 },
};

const fileInput = document.getElementById('file-input') as HTMLInputElement;
const dropZone = document.getElementById('drop-zone') as HTMLElement;
const availability = document.getElementById('availability') as HTMLElement;
const queue = document.getElementById('queue') as HTMLOListElement;
const processButton = document.getElementById('process') as HTMLButtonElement;
const clearButton = document.getElementById('clear') as HTMLButtonElement;
const status = document.getElementById('status') as HTMLElement;
const dpi = document.getElementById('dpi') as HTMLSelectElement;
const margin = document.getElementById('margin') as HTMLInputElement;
const paperPreset = document.getElementById(
  'paper-preset'
) as HTMLSelectElement;
const customPaperField = document.getElementById(
  'custom-paper-field'
) as HTMLElement;
const pageWidth = document.getElementById('page-width') as HTMLInputElement;
const pageHeight = document.getElementById('page-height') as HTMLInputElement;
const targetSize = document.getElementById('target-size') as HTMLInputElement;
const targetUnit = document.getElementById('target-unit') as HTMLSelectElement;
const outputBase = document.getElementById('output-base') as HTMLInputElement;
const appendDate = document.getElementById('append-date') as HTMLInputElement;
const crop = document.getElementById('crop') as HTMLInputElement;
const perspective = document.getElementById('perspective') as HTMLInputElement;
const removeShadow = document.getElementById(
  'remove-shadow'
) as HTMLInputElement;
const normalizePdf = document.getElementById(
  'normalize-pdf'
) as HTMLInputElement;
const deskew = document.getElementById('deskew') as HTMLInputElement;
const ocr = document.getElementById('ocr') as HTMLInputElement;
const resultPanel = document.getElementById('result') as HTMLElement;
const resultSummary = document.getElementById('result-summary') as HTMLElement;
const reportGrid = document.getElementById('report-grid') as HTMLElement;
const downloadButton = document.getElementById('download') as HTMLButtonElement;
const saveReportJsonButton = document.getElementById(
  'save-report-json'
) as HTMLButtonElement;
const saveReportPdfButton = document.getElementById(
  'save-report-pdf'
) as HTMLButtonElement;
const saveAllButton = document.getElementById('save-all') as HTMLButtonElement;
const retryButton = document.getElementById('retry') as HTMLButtonElement;
const restartButton = document.getElementById('restart') as HTMLButtonElement;
const progress = document.getElementById('progress') as HTMLProgressElement;
const progressWrap = document.getElementById('progress-wrap') as HTMLElement;
const progressLabel = document.getElementById('progress-label') as HTMLElement;

let selectedFiles: File[] = [];
const session = readNativeEngineSession();
let capabilities: NativeEngineCapabilities | null = null;
let prepared: PreparedResult | null = null;
let qualityPdfBlob: Blob | null = null;
let working = false;
let canRetry = false;

function fileExtension(file: File): string {
  return file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
}

function acceptsFile(file: File): boolean {
  return SUPPORTED_EXTENSIONS.has(fileExtension(file));
}

function localDateStamp(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function safeBaseName(value: string): string {
  let cleaned = value
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim();
  if (!cleaned) return '提交材料';
  if (RESERVED_WINDOWS_NAME.test(cleaned)) cleaned = `_${cleaned}`;
  let bytes = 0;
  let truncated = '';
  for (const character of cleaned) {
    const characterBytes = UTF8_ENCODER.encode(character).length;
    if (bytes + characterBytes > 200) break;
    truncated += character;
    bytes += characterBytes;
  }
  return truncated.replace(/[. ]+$/g, '').trim() || '提交材料';
}

function configuredOutputBase(): string {
  const base = safeBaseName(outputBase.value);
  return appendDate.checked ? `${base}-${localDateStamp()}` : base;
}

function updateProgress(progressValue: NativeEngineProgress) {
  progress.value = progressValue.percent;
  progressLabel.textContent = trText('{{percent}}% · {{message}}', {
    percent: progressValue.percent,
    message: progressValue.message,
  });
  status.textContent = progressValue.message;
}

interface WritableFileHandle {
  createWritable(): Promise<{
    write(data: Blob): Promise<void>;
    close(): Promise<void>;
  }>;
}

interface WritableDirectoryHandle {
  getFileHandle(
    name: string,
    options?: { create?: boolean }
  ): Promise<WritableFileHandle>;
}

interface SavePickerWindow extends Window {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types?: Array<{
      description: string;
      accept: Record<string, string[]>;
    }>;
  }) => Promise<WritableFileHandle>;
  showDirectoryPicker?: (options?: {
    mode?: 'read' | 'readwrite';
  }) => Promise<WritableDirectoryHandle>;
}

async function saveBlob(
  blob: Blob,
  suggestedName: string,
  description: string,
  extensions: string[]
): Promise<boolean> {
  const pickerWindow = window as SavePickerWindow;
  if (!pickerWindow.showSaveFilePicker) {
    downloadFile(blob, suggestedName);
    return true;
  }
  try {
    const handle = await pickerWindow.showSaveFilePicker({
      suggestedName,
      types: [
        {
          description,
          accept: {
            [blob.type || 'application/octet-stream']: extensions,
          },
        },
      ],
    });
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    return true;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return false;
    }
    throw error;
  }
}

function addFiles(files: FileList | null) {
  if (!files || working) return;
  let rejected = 0;
  for (const file of Array.from(files)) {
    if (
      selectedFiles.length >= MAX_FILES ||
      !acceptsFile(file) ||
      selectedFiles.some(
        (selected) =>
          selected.name === file.name &&
          selected.size === file.size &&
          selected.lastModified === file.lastModified
      )
    ) {
      rejected++;
      continue;
    }
    selectedFiles.push(file);
  }
  renderQueue();
  status.textContent = rejected
    ? trText('已忽略 {{count}} 个重复、超量或不受支持的文件。', {
        count: rejected,
      })
    : '';
}

function renderQueue() {
  queue.replaceChildren();
  selectedFiles.forEach((file, index) => {
    const row = document.createElement('li');
    row.className = 'queue-row';

    const info = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'queue-name';
    name.textContent = `${index + 1}. ${file.name}`;
    name.title = file.name;
    const meta = document.createElement('div');
    meta.className = 'queue-meta';
    meta.textContent = `${fileExtension(file).toUpperCase()} · ${formatBytes(
      file.size
    )}`;
    info.append(name, meta);

    const actions = document.createElement('div');
    actions.className = 'queue-actions';
    const up = document.createElement('button');
    up.type = 'button';
    up.textContent = '↑';
    up.disabled = working || index === 0;
    up.addEventListener('click', () => moveFile(index, -1));
    const down = document.createElement('button');
    down.type = 'button';
    down.textContent = '↓';
    down.disabled = working || index === selectedFiles.length - 1;
    down.addEventListener('click', () => moveFile(index, 1));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = trText('移除');
    remove.disabled = working;
    remove.addEventListener('click', () => {
      selectedFiles.splice(index, 1);
      renderQueue();
    });
    actions.append(up, down, remove);
    row.append(info, actions);
    queue.append(row);
  });
  updateControls();
}

function moveFile(index: number, delta: number) {
  if (working) return;
  const target = index + delta;
  if (target < 0 || target >= selectedFiles.length) return;
  [selectedFiles[index], selectedFiles[target]] = [
    selectedFiles[target],
    selectedFiles[index],
  ];
  renderQueue();
}

function workflowAvailable(): boolean {
  if (!session || !capabilities) return false;
  const operations = new Set(
    capabilities.operations.map((operation) => operation.id)
  );
  if (!operations.has('submission.prepare')) return false;
  if (
    (ocr.checked || normalizePdf.checked) &&
    !capabilities.engines.some(
      (engine) => engine.name === 'ocrmypdf' && engine.available
    )
  ) {
    return false;
  }
  return true;
}

function updateControls() {
  processButton.disabled =
    working || selectedFiles.length === 0 || !workflowAvailable();
  processButton.textContent = working
    ? trText('正在整理…')
    : trText('开始整理');
  clearButton.disabled = working || selectedFiles.length === 0;
  retryButton.classList.toggle('hidden', !canRetry || working);
  retryButton.disabled = working || selectedFiles.length === 0;
  downloadButton.disabled = working || !prepared;
  saveReportJsonButton.disabled = working || !prepared;
  saveReportPdfButton.disabled = working || !prepared;
  saveAllButton.disabled =
    working || !prepared || !(window as SavePickerWindow).showDirectoryPicker;
  syncImageOptions();
  syncPaperFields();
}

function syncImageOptions() {
  perspective.disabled = working || !crop.checked;
  if (!crop.checked) perspective.checked = false;
}

function syncPaperFields() {
  const preset = PAPER_PRESETS[paperPreset.value];
  customPaperField.classList.toggle('hidden', Boolean(preset));
  if (preset) {
    pageWidth.value = String(preset.width);
    pageHeight.value = String(preset.height);
  }
  pageWidth.disabled = working || Boolean(preset);
  pageHeight.disabled = working || Boolean(preset);
}

function configuredTargetBytes(): number {
  const amount = Math.max(0, Number(targetSize.value) || 0);
  return Math.round(amount * (targetUnit.value === 'KB' ? 1024 : 1024 ** 2));
}

async function initializeCapabilities() {
  if (!session) {
    availability.className = 'notice error';
    availability.textContent = trText(
      '未连接本机处理服务。请从桌面壳或本机入口打开此页面。'
    );
    updateControls();
    return;
  }
  try {
    capabilities = await new NativeEngineClient(session).getCapabilities();
    if (!workflowAvailable()) {
      throw new Error('本机引擎未全部就绪');
    }
    availability.className = 'notice ok';
    availability.textContent = trText(
      '本机引擎已就绪：扫描型 PDF 页面分类与渲染、图片裁边、透视校正、去阴影、纠斜、PDF 合并、元数据清理和 OCR 均在离线环境执行。'
    );
  } catch (error) {
    availability.className = 'notice error';
    availability.textContent = trText('本机引擎不可用：{{error}}', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  updateControls();
}

async function prepareSubmission() {
  if (
    working ||
    !session ||
    selectedFiles.length === 0 ||
    !workflowAvailable()
  ) {
    return;
  }
  const marginMm = Number(margin.value);
  if (!Number.isInteger(marginMm) || marginMm < 5 || marginMm > 30) {
    status.textContent = trText('页边距必须是 5 到 30 之间的整数毫米。');
    return;
  }
  const pageWidthMm = Number(pageWidth.value);
  const pageHeightMm = Number(pageHeight.value);
  if (
    !Number.isFinite(pageWidthMm) ||
    !Number.isFinite(pageHeightMm) ||
    pageWidthMm < 50 ||
    pageWidthMm > 1000 ||
    pageHeightMm < 50 ||
    pageHeightMm > 1000 ||
    marginMm * 2 >= Math.min(pageWidthMm, pageHeightMm)
  ) {
    status.textContent = trText(
      '纸张宽高必须是 50–1000 毫米，并留出大于两倍页边距的内容区域。'
    );
    return;
  }
  const targetBytes = configuredTargetBytes();
  if (targetBytes > 0 && targetBytes < 100 * 1024) {
    status.textContent = trText('目标大小至少为 100 KB，或设置为 0 不限制。');
    return;
  }

  working = true;
  canRetry = false;
  prepared = null;
  qualityPdfBlob = null;
  resultPanel.classList.add('hidden');
  progressWrap.classList.remove('hidden');
  progress.value = 0;
  progressLabel.textContent = trText('0% · 准备开始');
  status.textContent = trText('正在上传到本机受管目录并整理材料，请稍候…');
  updateControls();
  try {
    const result = await new NativeEngineClient(session).processFiles(
      'submission.prepare',
      selectedFiles,
      {
        outputName: `${configuredOutputBase()}.pdf`,
        options: {
          deskew: deskew.checked,
          ocr: ocr.checked,
          crop: crop.checked,
          perspective: crop.checked && perspective.checked,
          removeShadow: removeShadow.checked,
          normalizePdf: normalizePdf.checked,
          dpi: Number(dpi.value),
          pageWidthMm,
          pageHeightMm,
          targetBytes,
          marginMm,
        },
        onProgress: updateProgress,
      }
    );
    if (result.type !== 'file') {
      throw new Error('原生工作流没有返回 PDF 文件。');
    }
    const report = JSON.parse(result.report ?? '') as SubmissionReport;
    prepared = {
      blob: result.blob,
      filename: result.filename,
      report,
    };
    progress.value = 100;
    progressLabel.textContent = trText('100% · 完成后处理');
    status.textContent = trText('材料整理完成。');
    displayResult(prepared);
  } catch (error) {
    canRetry = true;
    status.textContent = trText('整理失败：{{error}}', {
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    working = false;
    updateControls();
  }
}

function imageProcessingSummary(
  enabled: boolean,
  processedCount: number,
  imageCount: number
): string {
  if (!enabled) return '未启用';
  if (imageCount === 0) return '无图片输入';
  return `已处理 ${processedCount}/${imageCount} 张`;
}

function displayResult(result: PreparedResult) {
  resultSummary.textContent = `${result.filename} · ${formatBytes(
    result.report.outputBytes
  )}`;
  reportGrid.replaceChildren();
  const items = [
    ['总页数', String(result.report.pageCount)],
    [
      '输入文件',
      `${result.report.inputCount} 个（PDF ${result.report.pdfInputCount} / 图片 ${result.report.imageInputCount}）`,
    ],
    [
      '页面规格',
      `${result.report.paper} · ${result.report.paperWidthMm} × ${result.report.paperHeightMm} mm · ${result.report.dpi} DPI`,
    ],
    [
      '目标大小',
      result.report.targetBytes > 0
        ? `${formatBytes(result.report.outputBytes)} / ${formatBytes(
            result.report.targetBytes
          )} · ${result.report.targetMet ? '已达标' : '未达标'}`
        : '未限制',
    ],
    [
      '自动裁边',
      imageProcessingSummary(
        result.report.cropEnabled,
        result.report.cropAppliedCount,
        result.report.rasterPageCount
      ),
    ],
    [
      '透视校正',
      imageProcessingSummary(
        result.report.perspectiveEnabled,
        result.report.perspectiveAppliedCount,
        result.report.rasterPageCount
      ),
    ],
    [
      '去阴影',
      imageProcessingSummary(
        result.report.shadowRemovalEnabled,
        result.report.shadowRemovedCount,
        result.report.rasterPageCount
      ),
    ],
    [
      '扫描型 PDF',
      result.report.pdfNormalizationEnabled
        ? result.report.pdfInputCount === 0
          ? '无 PDF 输入'
          : `已重建 ${result.report.pdfNormalizedCount} 份，保留受保护 PDF ${result.report.pdfPreservedCount} 份`
        : '未启用',
    ],
    ['自动纠斜', result.report.deskewEnabled ? '已启用' : '未启用'],
    ['中英文 OCR', result.report.ocrEnabled ? '已完成' : '未启用'],
    ['元数据清理', result.report.metadataRemoved ? '已完成' : '未完成'],
  ];
  for (const [label, value] of items) {
    const item = document.createElement('div');
    item.className = 'report-item';
    const strong = document.createElement('strong');
    strong.textContent = label;
    const span = document.createElement('span');
    span.textContent = value;
    item.append(strong, span);
    reportGrid.append(item);
  }
  const corrected = result.report.images.filter((image) => image.corrected);
  if (corrected.length > 0) {
    const note = document.createElement('p');
    note.className = 'warning';
    note.textContent = trText('{{count}} 张图片已自动纠斜：{{images}}', {
      count: corrected.length,
      images: corrected
        .map((image) => `${image.name} (${image.detectedAngle.toFixed(2)}°)`)
        .join('、'),
    });
    reportGrid.append(note);
  }
  const warnings = result.report.images.flatMap((image) =>
    image.warnings.map((warning) => `${image.name}：${warning.message}`)
  );
  warnings.push(
    ...result.report.pdfs.flatMap((pdf) =>
      pdf.warnings.map((warning) => `${pdf.name}：${warning.message}`)
    )
  );
  warnings.push(...result.report.warnings.map((warning) => warning.message));
  if (warnings.length > 0) {
    const note = document.createElement('p');
    note.className = 'warning';
    note.textContent = warnings.join(' ');
    reportGrid.append(note);
  }
  resultPanel.classList.remove('hidden');
  resultPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function reportBaseName(): string {
  return (prepared?.filename ?? '提交材料.pdf').replace(/\.pdf$/i, '');
}

function qualityReportData(report: SubmissionReport) {
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    outputFile: prepared?.filename ?? null,
    report,
  };
}

function qualityReportLines(result: PreparedResult): string[] {
  const report = result.report;
  const lines = [
    '提交材料质检报告',
    `输出文件：${result.filename}`,
    `导出时间：${new Date().toLocaleString()}`,
    `页数：${report.pageCount}`,
    `纸张：${report.paper} · ${report.paperWidthMm} × ${report.paperHeightMm} mm`,
    `清晰度：${report.dpi} DPI`,
    `输入：${report.inputCount} 个文件（PDF ${report.pdfInputCount}，图片 ${report.imageInputCount}）`,
    `目标大小：${
      report.targetBytes > 0
        ? `${formatBytes(report.outputBytes)} / ${formatBytes(
            report.targetBytes
          )}，${report.targetMet ? '已达标' : '未达标'}`
        : '未限制'
    }`,
    `PDF 页面归一化：${report.pdfNormalizationEnabled ? '已启用' : '未启用'}`,
    `PDF 重建：${report.pdfNormalizedCount} 份；受保护保留：${report.pdfPreservedCount} 份`,
    `裁边：${report.cropAppliedCount}/${report.rasterPageCount}；透视：${report.perspectiveAppliedCount}/${report.rasterPageCount}；去阴影：${report.shadowRemovedCount}/${report.rasterPageCount}`,
    `OCR：${report.ocrEnabled ? '已完成' : '未启用'}；元数据清理：${
      report.metadataRemoved ? '已完成' : '未完成'
    }`,
    '',
    'PDF 处理结果',
  ];
  if (report.pdfs.length === 0) lines.push('无 PDF 输入。');
  for (const pdf of report.pdfs) {
    lines.push(
      `${pdf.name}：${
        pdf.action === 'normalized-scan'
          ? '扫描页已重建'
          : pdf.action === 'preserved-text'
            ? '检测到文字层，已保留'
            : '检测到文档结构，已保留'
      }`
    );
    for (const warning of pdf.warnings) {
      lines.push(`  警告 [${warning.code}] ${warning.message}`);
    }
  }
  lines.push('', '栅格页处理结果');
  if (report.images.length === 0) lines.push('无图片或扫描页输入。');
  for (const image of report.images) {
    lines.push(
      `${image.name}：裁边 ${image.cropApplied ? '是' : '否'}；透视 ${
        image.perspectiveApplied ? '是' : '否'
      }；去阴影 ${image.shadowRemoved ? '是' : '否'}；纠斜角 ${
        image.corrected ? `${image.detectedAngle.toFixed(2)}°` : '未触发'
      }`
    );
    for (const warning of image.warnings) {
      lines.push(`  警告 [${warning.code}] ${warning.message}`);
    }
  }
  if (report.warnings.length > 0) {
    lines.push('', '任务级警告');
    for (const warning of report.warnings) {
      lines.push(`[${warning.code}] ${warning.message}`);
    }
  }
  return lines;
}

function wrapCanvasText(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  if (!text) return [''];
  const lines: string[] = [];
  let current = '';
  for (const character of text) {
    const candidate = current + character;
    if (current && context.measureText(candidate).width > maxWidth) {
      lines.push(current);
      current = character;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function canvasJpegBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error('无法生成质检报告页面')),
      'image/jpeg',
      0.92
    );
  });
}

async function createQualityReportPdf(result: PreparedResult): Promise<Blob> {
  if (qualityPdfBlob) return qualityPdfBlob;
  const pageWidth = 1240;
  const pageHeight = 1754;
  const margin = 90;
  const maxWidth = pageWidth - margin * 2;
  const maxY = pageHeight - margin;
  const pageCanvases: HTMLCanvasElement[] = [];
  let canvas: HTMLCanvasElement | null = null;
  let context: CanvasRenderingContext2D | null = null;
  let y = margin;
  let firstLine = true;

  const addPage = () => {
    canvas = document.createElement('canvas');
    canvas.width = pageWidth;
    canvas.height = pageHeight;
    context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器无法创建质检报告画布');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, pageWidth, pageHeight);
    context.fillStyle = '#111827';
    y = margin;
    firstLine = true;
    pageCanvases.push(canvas);
  };

  addPage();
  for (const sourceLine of qualityReportLines(result)) {
    const fontSize = firstLine ? 36 : 21;
    const lineHeight = firstLine ? 50 : 32;
    const font = `${
      firstLine ? '700' : '400'
    } ${fontSize}px "Microsoft YaHei", "Segoe UI", sans-serif`;
    context!.font = font;
    context!.fillStyle = firstLine ? '#111827' : '#374151';
    const wrapped = wrapCanvasText(context!, sourceLine, maxWidth);
    for (const line of wrapped) {
      if (y + lineHeight > maxY) {
        addPage();
        context!.font = font;
        context!.fillStyle = '#374151';
      }
      context!.fillText(line, margin, y + fontSize);
      y += lineHeight;
      firstLine = false;
    }
    if (!sourceLine) y += 10;
  }

  const pdf = await PDFDocument.create();
  for (const pageCanvas of pageCanvases) {
    const jpeg = await canvasJpegBlob(pageCanvas);
    const embedded = await pdf.embedJpg(await jpeg.arrayBuffer());
    const page = pdf.addPage([595.28, 841.89]);
    page.drawImage(embedded, {
      x: 0,
      y: 0,
      width: 595.28,
      height: 841.89,
    });
  }
  const bytes = await pdf.save();
  qualityPdfBlob = new Blob([new Uint8Array(bytes)], {
    type: 'application/pdf',
  });
  return qualityPdfBlob;
}

async function savePreparedPdf() {
  if (!prepared) return;
  try {
    const saved = await saveBlob(
      prepared.blob,
      prepared.filename,
      '整理后的 PDF',
      ['.pdf']
    );
    if (!saved) return;
    status.textContent = trText('PDF 已保存：{{name}}', {
      name: prepared.filename,
    });
  } catch (error) {
    status.textContent = trText('保存 PDF 失败：{{error}}', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function saveQualityJson() {
  if (!prepared) return;
  const blob = new Blob(
    [JSON.stringify(qualityReportData(prepared.report), null, 2)],
    { type: 'application/json' }
  );
  const name = `${reportBaseName()}-QA.json`;
  return saveBlob(blob, name, '质检报告 JSON', ['.json'])
    .then((saved) => {
      if (saved) {
        status.textContent = trText('质检 JSON 已保存：{{name}}', { name });
      }
    })
    .catch((error) => {
      status.textContent = trText('保存质检 JSON 失败：{{error}}', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
}

async function saveQualityPdf() {
  if (!prepared) return;
  try {
    const blob = await createQualityReportPdf(prepared);
    const name = `${reportBaseName()}-QA.pdf`;
    const saved = await saveBlob(blob, name, '质检报告 PDF', ['.pdf']);
    if (!saved) return;
    status.textContent = trText('质检 PDF 已保存：{{name}}', { name });
  } catch (error) {
    status.textContent = trText('保存质检 PDF 失败：{{error}}', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function availableDirectoryName(
  directory: WritableDirectoryHandle,
  requestedName: string
): Promise<string> {
  const dot = requestedName.lastIndexOf('.');
  const stem = dot > 0 ? requestedName.slice(0, dot) : requestedName;
  const extension = dot > 0 ? requestedName.slice(dot) : '';
  for (let index = 0; index < 10_000; index += 1) {
    const candidate =
      index === 0 ? requestedName : `${stem} (${index})${extension}`;
    try {
      await directory.getFileHandle(candidate);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        return candidate;
      }
      throw error;
    }
  }
  throw new Error('目标文件夹中没有可用的文件名');
}

async function saveAllOutputs() {
  if (!prepared) return;
  const pickerWindow = window as SavePickerWindow;
  if (!pickerWindow.showDirectoryPicker) return;
  try {
    const directory = await pickerWindow.showDirectoryPicker({
      mode: 'readwrite',
    });
    const qualityPdf = await createQualityReportPdf(prepared);
    const qualityJson = new Blob(
      [JSON.stringify(qualityReportData(prepared.report), null, 2)],
      { type: 'application/json' }
    );
    const outputs = [
      { name: prepared.filename, blob: prepared.blob },
      { name: `${reportBaseName()}-QA.json`, blob: qualityJson },
      { name: `${reportBaseName()}-QA.pdf`, blob: qualityPdf },
    ];
    for (const output of outputs) {
      const name = await availableDirectoryName(directory, output.name);
      const handle = await directory.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(output.blob);
      await writable.close();
    }
    status.textContent = trText(
      '已保存 PDF、质检 JSON 和质检 PDF 到所选文件夹。'
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    status.textContent = trText('保存全部失败：{{error}}', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function resetSubmission() {
  selectedFiles = [];
  prepared = null;
  qualityPdfBlob = null;
  canRetry = false;
  resultPanel.classList.add('hidden');
  progressWrap.classList.add('hidden');
  progress.value = 0;
  progressLabel.textContent = '';
  status.textContent = '';
  renderQueue();
}

fileInput.addEventListener('change', () => {
  addFiles(fileInput.files);
  fileInput.value = '';
});
dropZone.addEventListener('click', () => fileInput.click());
dropZone.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    fileInput.click();
  }
});
dropZone.addEventListener('dragover', (event) => {
  event.preventDefault();
  dropZone.classList.add('drag');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag'));
dropZone.addEventListener('drop', (event) => {
  event.preventDefault();
  dropZone.classList.remove('drag');
  addFiles(event.dataTransfer?.files ?? null);
});
ocr.addEventListener('change', () => {
  void initializeCapabilities();
});
normalizePdf.addEventListener('change', () => {
  void initializeCapabilities();
});
crop.addEventListener('change', syncImageOptions);
paperPreset.addEventListener('change', syncPaperFields);
processButton.addEventListener('click', prepareSubmission);
retryButton.addEventListener('click', prepareSubmission);
clearButton.addEventListener('click', resetSubmission);
downloadButton.addEventListener('click', () => void savePreparedPdf());
saveReportJsonButton.addEventListener('click', () => void saveQualityJson());
saveReportPdfButton.addEventListener('click', () => void saveQualityPdf());
saveAllButton.addEventListener('click', () => void saveAllOutputs());
restartButton.addEventListener('click', resetSubmission);

renderQueue();
syncImageOptions();
syncPaperFields();
void initializeCapabilities();

if (new URLSearchParams(location.search).has('report-selftest')) {
  const sampleReport = {
    inputCount: 2,
    pdfInputCount: 1,
    imageInputCount: 1,
    pageCount: 2,
    outputBytes: 123456,
    paper: 'A4',
    paperWidthMm: 210,
    paperHeightMm: 297,
    dpi: 200,
    deskewEnabled: true,
    cropEnabled: true,
    perspectiveEnabled: true,
    shadowRemovalEnabled: true,
    pdfNormalizationEnabled: true,
    ocrEnabled: true,
    metadataRemoved: true,
    rasterPageCount: 2,
    normalizedPdfPageCount: 1,
    pdfNormalizedCount: 1,
    pdfPreservedCount: 0,
    targetBytes: 0,
    targetMet: true,
    targetCompressionAttempted: false,
    targetCompressionMethods: [],
    targetInitialBytes: 0,
    targetReason: 'disabled',
    cropAppliedCount: 2,
    perspectiveAppliedCount: 1,
    shadowRemovedCount: 2,
    pdfs: [
      {
        name: 'selftest.pdf',
        action: 'normalized-scan',
        warnings: [],
      },
    ],
    warnings: [],
    images: [
      {
        name: 'selftest.pdf · 第 1 页',
        sourceType: 'pdf-page',
        detectedAngle: 0,
        corrected: false,
        cropApplied: true,
        perspectiveApplied: true,
        shadowRemoved: true,
        warnings: [],
      },
    ],
  } as SubmissionReport;
  void createQualityReportPdf({
    blob: new Blob(),
    filename: 'selftest.pdf',
    report: sampleReport,
  })
    .then((blob) => {
      document.documentElement.dataset.qaReportSelfTest =
        blob.size > 1000 ? 'pass' : 'fail';
    })
    .catch(() => {
      document.documentElement.dataset.qaReportSelfTest = 'fail';
    });
}
