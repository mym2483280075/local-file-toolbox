/* eslint-disable @typescript-eslint/no-require-imports -- sandboxed Electron preload uses CommonJS. */
const { contextBridge, ipcRenderer } = require('electron');

const session = ipcRenderer.sendSync('lft:get-native-session');
if (session && typeof session === 'object') {
  contextBridge.exposeInMainWorld(
    '__LOCAL_FILE_TOOLBOX_ENGINE__',
    Object.freeze({
      baseUrl: String(session.baseUrl),
      token: String(session.token),
    })
  );
}

contextBridge.exposeInMainWorld(
  '__LOCAL_FILE_TOOLBOX_DESKTOP__',
  Object.freeze({
    platform: process.platform,
    desktop: true,
  })
);
