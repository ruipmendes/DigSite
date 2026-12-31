import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, 'public');
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp'
};

/**
 * Serves the OBS browser-source page and pushes game events to it over WS.
 * The overlay is just another consumer of engine events, so it can be swapped
 * or duplicated (e.g. a mobile view) without touching game logic.
 */
export function startOverlay(port, options = {}) {
  const mode = options.mode || 'stack';
  const imagesDir = options.imagesDir || null;
  const server = http.createServer((req, res) => {
    let url = (req.url || '/').split('?')[0];

    // uploaded item images: /img/<file> -> imagesDir (check raw url, not normalized)
    if (url.startsWith('/img/') && imagesDir) {
      const file = path.join(imagesDir, path.basename(url)); // basename blocks traversal
      fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); res.end('not found'); return; }
        res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-cache' });
        res.end(data);
      });
      return;
    }

    if (url === '/') url = '/index.html';
    const safe = path.normalize(url).replace(/^(\.\.[/\\])+/, '');
    const file = path.join(PUBLIC, safe);
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  });

  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws) => ws.send(JSON.stringify({ type: 'hello', mode })));

  wss.on('error', () => {}); // errors surface on the http server below; don't let this re-throw

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\n⛔ Overlay port ${port} is already in use.`);
      console.error('   Another copy of Digsite is probably still running. Options:');
      console.error(`     • close it, or`);
      console.error(`     • set a different port:  OVERLAY_PORT=7374 npm run sim`);
      console.error(`   Find it on Windows:  netstat -ano | findstr ${port}   then  taskkill /PID <pid> /F\n`);
    } else {
      console.error('Overlay server error:', err.message);
    }
    process.exit(1);
  });

  server.listen(port);

  return {
    url: `http://localhost:${port}`,
    broadcast(event) {
      const msg = JSON.stringify(event);
      for (const c of wss.clients) if (c.readyState === 1) c.send(msg);
    },
    close: () => server.close()
  };
}
