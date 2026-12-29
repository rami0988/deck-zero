import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { Room, type IO } from './Room';

const PORT = Number(process.env.PORT ?? 3001);
const DIST = resolve(fileURLToPath(new URL('../dist', import.meta.url)));
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml',
};

// Serves the built game too, so production is one process on one port.
const http = createServer((req, res) => {
  let path = '/';
  try { path = decodeURIComponent((req.url ?? '/').split('?')[0]); } catch { /* malformed URL: serve the index */ }
  let file = normalize(join(DIST, path));
  if (file !== DIST && !file.startsWith(DIST + sep)) { res.writeHead(403).end(); return; }
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html');
  if (!existsSync(file)) { res.writeHead(404).end('Game server is running. Run "npm run build" to serve the game from here.'); return; }
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});

// Optional: only let these pages play on this server. CORS does not cover WebSockets, so check the
// Origin header ourselves. A page served by this same process is always allowed.
const ALLOWED = (process.env.CLIENT_ORIGIN ?? '').split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);
const io: IO = new Server(http, {
  maxHttpBufferSize: 1e5, perMessageDeflate: false, transports: ['websocket'],
  allowRequest: (req, done) => {
    const from = req.headers.origin;
    done(null, !ALLOWED.length || !from || ALLOWED.includes(from) || from.split('://')[1] === req.headers.host);
  },
});
const rooms = new Map<string, Room>();
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const newCode = () => {
  let c = '';
  do c = Array.from({ length: 4 }, () => LETTERS[(Math.random() * LETTERS.length) | 0]).join(''); while (rooms.has(c));
  return c;
};

io.on('connection', (sock) => {
  let room: Room | null = null;
  const leave = () => {
    room?.remove(sock.id);
    if (room?.empty) rooms.delete(room.code);
    room = null;
  };
  sock.on('join', (m, ack) => {
    if (typeof ack !== 'function') return;
    leave();
    const code = m?.create ? newCode() : String(m?.code ?? '').trim().toUpperCase();
    let r = rooms.get(code);
    if (!r && m?.create) rooms.set(code, (r = new Room(code)));
    if (!r) return ack({ ok: false, error: `There is no room called ${code.slice(0, 8) || '(blank)'}. Check the code.` });
    const error = r.add(sock, m?.name);
    if (error) return ack({ ok: false, error });
    room = r;
    ack({ ok: true, lobby: r.state() });
  });
  sock.on('lobby', (m) => room?.update(sock.id, m));
  sock.on('rules', (m) => room?.rules(sock.id, m));
  sock.on('input', (f) => room?.input(sock.id, f));
  sock.on('clock', (t, ack) => { if (typeof ack === 'function') ack(t); });
  sock.on('leave', leave);
  sock.on('disconnect', leave);
});

http.listen(PORT, () => console.log(`Deck Zero server on http://localhost:${PORT}`));
