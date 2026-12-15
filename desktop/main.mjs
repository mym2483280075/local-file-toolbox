import { existsSync } from 'node:fs';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, session } from 'electron';
import { startStaticServer } from './static-server.mjs';

const DESKTOP_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = app.isPackaged
  ? process.resourcesPath
  : findProjectRoot(DESKTOP_DIR);
const SMOKE_REPORT = argumentValue('--smoke-report');
const IS_SMOKE_TEST = Boolean(SMOKE_REPORT);

let mainWindow = null;
let staticServer = null;
let nativeService = null;
let nativeBaseUrl = null;
let nativeToken = null;
let staticOrigin = null;
let allowQuit = false;
let shuttingDown = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  app.whenReady().then(bootstrap).catch(failStartup);
}

async function bootstrap() {
  app.setAppUserModelId('local.file.toolbox');
  Menu.setApplicationMenu(null);

  const paths = desktopPaths();
  await Promise.all([
    mkdir(paths.inputRoot, { recursive: true }),
    mkdir(paths.outputRoot, { recursive: true }),
    mkdir(paths.stateDir, { recursive: true }),
  ]);

  staticServer = await startStaticServer({ root: paths.webRoot });
  staticOrigin = staticServer.origin;

  // eslint-disable-next-line no-unsanitized/method -- paths come from app resources.
  const serviceModule = await import(pathToFileURL(paths.servicePath).href);
  nativeService = await serviceModule.createEngineService({
    inputRoots: [paths.inputRoot],
    outputRoot: paths.outputRoot,
    stateDir: paths.stateDir,
    allowedOrigins: [staticOrigin],
  });
  nativeBaseUrl = await nativeService.start();
  nativeToken = nativeService.token;

  configureSessionNetwork(nativeBaseUrl);
  registerDesktopIpc();
  createApplicationWindow();
  void configureAutoUpdates();

  if (IS_SMOKE_TEST) {
    await runSmokeTest();
    return;
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createApplicationWindow();
  });
}

async function configureAutoUpdates() {
  if (!app.isPackaged || IS_SMOKE_TEST) return;
  const updateConfig = path.join(process.resourcesPath, 'app-update.yml');
  if (!existsSync(updateConfig)) return;

  try {
    const { autoUpdater } = await import('electron-updater');
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowDowngrade = false;
    autoUpdater.allowPrerelease = false;
    autoUpdater.allowInsecureFeed = false;
    autoUpdater.disableWebInstaller = true;
    autoUpdater.on('error', (error) => {
      console.error(`Desktop update check failed: ${error.message}`);
    });
    autoUpdater.on('update-downloaded', (info) => {
      void promptToInstallUpdate(autoUpdater, info);
    });
    const timer = setTimeout(() => {
      void autoUpdater.checkForUpdates().catch((error) => {
        console.error(`Desktop update check failed: ${error.message}`);
      });
    }, 10_000);
    timer.unref();
  } catch (error) {
    console.error(
      `Desktop updater initialization failed: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}

async function promptToInstallUpdate(autoUpdater, info) {
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: '更新已就绪',
    message: `${app.getName()} ${info.version} 已下载`,
    detail: '选择“稍后”时，更新会在应用退出后自动安装。',
    buttons: ['重启并安装', '稍后'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (result.response === 0) {
    setImmediate(() => autoUpdater.quitAndInstall(false, true));
  }
}

function createApplicationWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 960,
    minHeight: 680,
    show: false,
    backgroundColor: '#111827',
    title: '文件工具箱',
    ...(app.isPackaged
      ? {}
      : {
          icon: path.join(
            PROJECT_ROOT,
            'public',
            'images',
            'favicon-512x512.png'
          ),
        }),
    webPreferences: {
      preload: path.join(DESKTOP_DIR, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      devTools: !app.isPackaged,
    },
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isStaticApplicationUrl(url)) event.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  mainWindow.webContents.on('did-fail-load', (_event, code, description) => {
    console.error(`Desktop window failed to load: ${code} ${description}`);
  });
  mainWindow.once('ready-to-show', () => {
    if (!IS_SMOKE_TEST) mainWindow?.show();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    if (!IS_SMOKE_TEST) app.quit();
  });
  void mainWindow.loadURL(`${staticOrigin}/toolbox.html`);
}

function configureSessionNetwork(nativeOrigin) {
  const allowedOrigins = new Set([staticOrigin, new URL(nativeOrigin).origin]);
  session.defaultSession.setPermissionRequestHandler(
    (_webContents, _permission, callback) => callback(false)
  );
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      const allowed = (() => {
        try {
          return allowedOrigins.has(new URL(details.url).origin);
        } catch {
          return false;
        }
      })();
      callback({ cancel: !allowed });
    }
  );
}

function registerDesktopIpc() {
  ipcMain.on('lft:get-native-session', (event) => {
    const trusted =
      mainWindow &&
      event.sender === mainWindow.webContents &&
      event.senderFrame === mainWindow.webContents.mainFrame &&
      nativeBaseUrl;
    event.returnValue = trusted
      ? { baseUrl: nativeBaseUrl, token: nativeToken }
      : null;
  });
}

function isStaticApplicationUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === staticOrigin && !url.username && !url.password;
  } catch {
    return false;
  }
}

async function runSmokeTest() {
  const loaded = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Desktop smoke test timed out.')),
      45_000
    );
    mainWindow?.webContents.once('did-finish-load', () => {
      clearTimeout(timer);
      resolve();
    });
    mainWindow?.webContents.once(
      'did-fail-load',
      (_event, code, description) => {
        clearTimeout(timer);
        reject(new Error(`Desktop smoke page failed: ${code} ${description}`));
      }
    );
  });
  if (!mainWindow?.webContents.isLoading()) {
    await loaded;
  } else {
    await loaded;
  }

  const renderer = await mainWindow.webContents.executeJavaScript(
    `(async () => {
      let externalRequestBlocked = false;
      try {
        await fetch('https://example.com/', { cache: 'no-store' });
      } catch {
        externalRequestBlocked = true;
      }
      return {
        title: document.title,
        hasNativeSession: Boolean(window.__LOCAL_FILE_TOOLBOX_ENGINE__),
        hasDesktopMarker: Boolean(window.__LOCAL_FILE_TOOLBOX_DESKTOP__),
        hasNodeRequire: typeof require === 'function',
        externalRequestBlocked
      };
    })()`,
    true
  );
  const headers = { Authorization: `Bearer ${nativeToken}` };
  const healthResponse = await fetch(`${nativeBaseUrl}/v1/health`, { headers });
  const capabilitiesResponse = await fetch(`${nativeBaseUrl}/v1/capabilities`, {
    headers,
  });
  const capabilities = await capabilitiesResponse.json();
  const sampleSource = app.isPackaged
    ? path.join(process.resourcesPath, 'smoke', 'sample.pdf')
    : path.join(PROJECT_ROOT, 'src', 'tests', 'fixtures', 'sample.pdf');
  const sampleTarget = path.join(
    app.getPath('userData'),
    'desktop-input',
    'desktop-smoke.pdf'
  );
  await copyFile(sampleSource, sampleTarget);
  const createTaskResponse = await fetch(`${nativeBaseUrl}/v1/tasks`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      operation: 'pdf.page-count',
      inputPaths: [sampleTarget],
    }),
  });
  const createdTask = await createTaskResponse.json();
  let nativeTask = null;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const taskResponse = await fetch(
      `${nativeBaseUrl}/v1/tasks/${createdTask.id}`,
      { headers }
    );
    nativeTask = await taskResponse.json();
    if (
      ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(
        nativeTask.status
      )
    ) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await fetch(`${nativeBaseUrl}/v1/tasks/${createdTask.id}`, {
    method: 'DELETE',
    headers,
  }).catch(() => {});
  await rm(sampleTarget, { force: true }).catch(() => {});
  const report = {
    schemaVersion: 1,
    ok:
      healthResponse.ok &&
      capabilitiesResponse.ok &&
      renderer.hasNativeSession &&
      renderer.hasDesktopMarker &&
      !renderer.hasNodeRequire &&
      renderer.externalRequestBlocked &&
      (process.platform !== 'win32' ||
        capabilities.networkSandbox?.enabled === true) &&
      capabilities.engines?.every(
        (engine) => engine.networkAccess === 'none'
      ) &&
      nativeTask?.status === 'succeeded',
    packaged: app.isPackaged,
    title: renderer.title,
    renderer,
    staticOrigin,
    nativeOrigin: nativeBaseUrl,
    engineCount: capabilities.engines?.length ?? 0,
    operationCount: capabilities.operations?.length ?? 0,
    nativeNetworkSandbox: capabilities.networkSandbox ?? null,
    engineNetworkAccessAllNone: capabilities.engines?.every(
      (engine) => engine.networkAccess === 'none'
    ),
    createTaskStatus: createTaskResponse.status,
    createTaskPayload: createdTask,
    nativeTaskStatus: nativeTask?.status ?? null,
    nativeTaskError: nativeTask?.error ?? null,
    nativePageCount: nativeTask?.result?.report ?? null,
  };
  const reportPath = path.resolve(SMOKE_REPORT);
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`DESKTOP_SMOKE ${JSON.stringify(report)}\n`);
  await shutdown();
  app.exit(report.ok ? 0 : 1);
}

async function shutdown() {
  if (shuttingDown) return shuttingDown;
  shuttingDown = (async () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.destroy();
      mainWindow = null;
    }
    if (nativeService) {
      await nativeService.close().catch(() => {});
      nativeService = null;
    }
    if (staticServer) {
      await staticServer.close().catch(() => {});
      staticServer = null;
    }
  })();
  return shuttingDown;
}

function desktopPaths() {
  const root = app.isPackaged ? process.resourcesPath : PROJECT_ROOT;
  const userData = app.getPath('userData');
  return {
    webRoot: app.isPackaged
      ? path.join(root, 'web')
      : path.join(PROJECT_ROOT, 'dist'),
    servicePath: app.isPackaged
      ? path.join(root, 'native-service', 'service.mjs')
      : path.join(PROJECT_ROOT, 'native-service', 'service.mjs'),
    inputRoot: path.join(userData, 'desktop-input'),
    outputRoot: path.join(userData, 'desktop-output'),
    stateDir: path.join(userData, 'native-state'),
  };
}

function argumentValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

function findProjectRoot(startDirectory) {
  let directory = startDirectory;
  while (true) {
    if (existsSync(path.join(directory, 'package.json'))) return directory;
    const parent = path.dirname(directory);
    if (parent === directory) {
      throw new Error('Could not locate the desktop project root.');
    }
    directory = parent;
  }
}

async function failStartup(error) {
  const report = {
    schemaVersion: 1,
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  };
  console.error(`Desktop startup failed: ${report.error}`);
  if (SMOKE_REPORT) {
    try {
      const reportPath = path.resolve(SMOKE_REPORT);
      await mkdir(path.dirname(reportPath), { recursive: true });
      await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    } catch {
      // The startup error remains visible on stderr.
    }
  }
  await shutdown();
  app.exit(1);
}

app.on('before-quit', (event) => {
  if (allowQuit) return;
  event.preventDefault();
  void shutdown().finally(() => {
    allowQuit = true;
    app.quit();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
