import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

const MIME_TYPES = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.otf', 'font/otf'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.ttf', 'font/ttf'],
  ['.wasm', 'application/wasm'],
  ['.webmanifest', 'application/manifest+json'],
  ['.webp', 'image/webp'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
]);

const CSP = [
  "default-src 'self' blob: data:",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline'",
  "connect-src 'self' http://127.0.0.1:*",
  "img-src 'self' blob: data:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "frame-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

export async function startStaticServer({ root }) {
  const rootPath = path.resolve(root);
  const rootStat = await stat(rootPath);
  if (!rootStat.isDirectory()) {
    throw new Error(`Desktop web root is not a directory: ${rootPath}`);
  }

  const server = http.createServer((request, response) => {
    void serveRequest(rootPath, request, response);
  });
  server.on('clientError', (_error, socket) => {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Desktop static server did not bind a TCP port.');
  }
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

async function serveRequest(rootPath, request, response) {
  setSecurityHeaders(response);
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' });
    response.end();
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(
      new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    );
  } catch {
    response.writeHead(400);
    response.end();
    return;
  }
  const relative = pathname === '/' ? 'toolbox.html' : pathname.slice(1);
  const target = path.resolve(rootPath, relative);
  const fromRoot = path.relative(rootPath, target);
  if (
    fromRoot.startsWith('..') ||
    path.isAbsolute(fromRoot) ||
    fromRoot.includes('\0')
  ) {
    response.writeHead(403);
    response.end();
    return;
  }

  let fileStat;
  try {
    fileStat = await stat(target);
  } catch (error) {
    response.writeHead(error?.code === 'ENOENT' ? 404 : 500);
    response.end();
    return;
  }
  if (!fileStat.isFile()) {
    response.writeHead(404);
    response.end();
    return;
  }

  const extension = path.extname(target).toLowerCase();
  response.setHeader(
    'Content-Type',
    MIME_TYPES.get(extension) ?? 'application/octet-stream'
  );
  response.setHeader('Accept-Ranges', 'bytes');
  response.setHeader(
    'Cache-Control',
    extension === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable'
  );

  const range = parseRange(request.headers.range, fileStat.size);
  if (range === 'invalid') {
    response.writeHead(416, {
      'Content-Range': `bytes */${fileStat.size}`,
    });
    response.end();
    return;
  }
  if (range) {
    response.writeHead(206, {
      'Content-Length': range.end - range.start + 1,
      'Content-Range': `bytes ${range.start}-${range.end}/${fileStat.size}`,
    });
  } else {
    response.writeHead(200, { 'Content-Length': fileStat.size });
  }
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  createReadStream(target, range ?? undefined).pipe(response);
}

function setSecurityHeaders(response) {
  response.setHeader('Content-Security-Policy', CSP);
  response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
}

function parseRange(value, size) {
  if (!value) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match) return 'invalid';
  const start = match[1] ? Number(match[1]) : null;
  const end = match[2] ? Number(match[2]) : null;
  if (start === null && end === null) return 'invalid';
  const resolvedStart =
    start === null ? Math.max(0, size - Number(end)) : Number(start);
  const resolvedEnd =
    start === null ? size - 1 : end === null ? size - 1 : Number(end);
  if (
    !Number.isSafeInteger(resolvedStart) ||
    !Number.isSafeInteger(resolvedEnd) ||
    resolvedStart < 0 ||
    resolvedEnd < resolvedStart ||
    resolvedStart >= size
  ) {
    return 'invalid';
  }
  return {
    start: resolvedStart,
    end: Math.min(resolvedEnd, size - 1),
  };
}
