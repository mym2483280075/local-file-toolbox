# Electron desktop shell

This directory contains the Windows desktop shell for the B1 toolbox.

## Architecture

- Electron 45 starts the existing native engine service in the main process.
- A random loopback-only Node HTTP server serves `dist/`.
- The native service and static server use two different random loopback ports.
- `preload.cjs` exposes only `{ baseUrl, token }` through context isolation.
- Renderer windows use sandboxing, no Node integration and no `<webview>`.
- External HTTP/HTTPS requests, navigation, popups and permissions are denied.
- The service source is bundled into `desktop/runtime/native-service/service.mjs`;
  workers and manifests stay as real files so managed Python/Node engines can run.
- The Electron main process is bundled into `desktop/runtime/main.mjs`, including
  `electron-updater`, so packaged applications do not depend on `node_modules`.
- Electron/Web resources are packaged separately from the 675 MB native engine tree.

## Commands

```powershell
npm run desktop:runtime
npm run test:desktop
npm run desktop:smoke
npm run desktop:pack
npm run desktop:dist
```

Outputs:

- `release/win-unpacked/文件工具箱.exe`
- `release/local-file-toolbox-2.8.12-x64.exe`
- `desktop/smoke-result.json`

`desktop:smoke` and packaged `--smoke-report <path>` verify:

- native session injection;
- no renderer `require`;
- blocked external request;
- engine/operation discovery;
- a real qpdf page-count task inside managed input storage.

## Build cache on Windows

The project uses ESM (`"type": "module"`). Do not put
`ELECTRON_BUILDER_CACHE` inside this repository, because electron-builder's
CommonJS icon helper will be interpreted as ESM. Use a cache outside the project:

```powershell
$builderRoot = Join-Path $env:AI_ROOT '.cache\local-file-toolbox-builder'
$env:ELECTRON_BUILDER_CACHE = Join-Path $builderRoot 'cache'
$env:TEMP = Join-Path $builderRoot 'temp'
$env:TMP = $env:TEMP
```

## Current release boundaries

- Windows x64 only.
- The ordinary test installer remains unsigned. Formal releases use
  `electron-builder.release.mjs`, which fails unless signing and HTTPS update
  coordinates are configured.
- Packaged applications check for updates only when `app-update.yml` exists.
  Windows updates retain `electron-updater`'s Authenticode publisher verification.
- Staged rollout is controlled by `stagingPercentage` in `latest.yml`. Rollback is
  a newer patch release built from the last known-good source, not a downgrade.
- Renderer network access is blocked. Native CLI/Python processes run in a Windows
  AppContainer with no network capability and explicit read/write roots.
- Linux and macOS packaging are not implemented.

See `docs/RELEASE_HARDENING.md` for required environment variables and the
release/rollback procedure.
