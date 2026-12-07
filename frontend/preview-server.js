/**
 * Local preview server for the share / join session page.
 *
 * Reproduces the production routing:
 *   /s/<code>   -> ShareSession.html
 *   /join/<code>-> ShareSession.html
 *   /logo.png   -> frontend/public/logo.png
 *
 * Usage (from the repo root):
 *   node frontend/preview-server.js
 * Then open http://localhost:4173/s/123456
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const port = Number(process.env.PORT) || 4173;
const root = __dirname;

const pagePath = path.join(root, 'src', 'pages', 'ShareSession.html');
const logoPath = path.join(root, 'public', 'logo.png');

function sendFile(res, filePath, contentType) {
  fs.readFile(filePath, (error, data) => {
    if (error) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(`Could not read ${filePath}`);
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent(
    new URL(req.url, `http://localhost:${port}`).pathname,
  );

  if (pathname === '/logo.png') {
    return sendFile(res, logoPath, 'image/png');
  }

  const isJoinPage =
    pathname === '/' ||
    pathname.startsWith('/s/') ||
    pathname === '/join' ||
    pathname.startsWith('/join/');

  if (isJoinPage) {
    return sendFile(res, pagePath, 'text/html; charset=utf-8');
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

server.listen(port, () => {
  console.log('Share page preview running:');
  console.log(`  http://localhost:${port}/s/123456`);
  console.log(`  http://localhost:${port}/join/123456`);
  console.log(`  http://localhost:${port}/join?code=123456`);
  console.log(`Logo: http://localhost:${port}/logo.png`);
  console.log('Press Ctrl+C to stop.');
});
