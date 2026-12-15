// Isolated manual browser check. No real credentials, KV, or outbound network.
// Run: node worker/poster-browser-check.mjs
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { deflateSync, crc32 } from 'node:zlib';
import worker from './worker.js';

function png(red, green, blue) {
    const chunk = (type, bytes) => {
        const body = Buffer.concat([Buffer.from(type), bytes]);
        const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length);
        const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
        return Buffer.concat([size, body, crc]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(96); header.writeUInt32BE(128, 4); header[8] = 8; header[9] = 2;
    const pixels = Buffer.alloc(128 * (1 + 96 * 3));
    for (let y = 0; y < 128; y++) for (let x = 0; x < 96; x++) {
        const i = y * 289 + 1 + x * 3;
        pixels[i] = red; pixels[i + 1] = green; pixels[i + 2] = blue;
    }
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

const movie = { name: 'fixture', pointer: 1, chunks: ['fixture.mp4'], posterUrl: 'https://chunkplayer.barnaby.tv/fixturechunks/other/poster.jpg' };
const kv = new Map([
    ['app_state', JSON.stringify({ normalMoviesArray: [{ ...movie, pointer: 2 }], punishmentMoviesArray: [], rewardMoviesArray: [] })],
    ['daily_data', JSON.stringify({ roll: 18, normalMovie: movie })]
]);
const images = new Map([['/fixturechunks/other/poster.jpg', { bytes: png(190, 45, 40), type: 'image/png' }]]);
const hits = new Map();
const env = {
    ENVIRONMENT: 'development', ADMIN_LEVEL_1_PASSWORD: 'fixture-only',
    ADMIN_SESSION_SECRET: 'isolated-browser-fixture-not-a-production-secret',
    ADMIN_LOGIN_RATE_LIMITER: { limit: async () => ({ success: true }) },
    B2_KEY_ID: 'fixture', B2_APPLICATION_KEY: 'fixture',
    MOVIE_STORAGE: {
        get: async (key, options) => options?.type === 'json' ? JSON.parse(kv.get(key) || 'null') : kv.get(key),
        put: async (key, value) => { kv.set(key, value); }
    }
};
globalThis.fetch = async (url, options) => {
    if (url.endsWith('/b2_authorize_account')) return Response.json({ apiUrl: 'https://fixture.invalid', authorizationToken: 'fixture', allowed: { bucketId: 'fixture' } });
    if (url.endsWith('/b2_get_upload_url')) return Response.json({ uploadUrl: 'https://fixture.invalid/upload', authorizationToken: 'fixture' });
    if (url === 'https://fixture.invalid/upload') {
        images.set('/' + options.headers['X-Bz-File-Name'], { bytes: Buffer.from(options.body), type: options.headers['Content-Type'] });
        return Response.json({ fileId: 'fixture' });
    }
    throw new Error(`External networking is disabled: ${url}`);
};

const page = `<!doctype html><meta charset="utf-8"><title>Isolated poster cache check</title>
<style>body{font:18px system-ui;background:#202124;color:white;margin:40px}img{display:block;width:192px;height:256px;margin:20px 0}button{padding:12px}output{display:block;margin:12px 0;overflow-wrap:anywhere}</style>
<h1>Isolated poster cache check</h1><p>Red = cached original. Blue = new upload.</p>
<img id="poster" alt="Current test poster"><output id="url"></output><output id="status"></output><output id="toast"></output>
<button id="upload">Upload blue test poster</button><button id="refresh">Load current daily data</button>
<script src="/services/apiService.js"></script><script src="/services/adminService.js"></script><script src="/services/posterService.js"></script>
<script>
const ErrorHandler = { handle: console.error };
const api = new ApiService(location.origin);
const admin = new AdminService(api, { showToast(message) { document.getElementById('toast').textContent = message; } });
const posters = new PosterService();
async function refresh() {
  const daily = await (await fetch('/get-daily-data')).json();
  posters.setSource(document.getElementById('poster'), daily.normalMovie.posterUrl);
  document.getElementById('url').textContent = daily.normalMovie.posterUrl;
}
document.getElementById('refresh').onclick = refresh;
document.getElementById('upload').onclick = async () => {
  const button = document.getElementById('upload'); button.disabled = true;
  try {
    await admin.login('fixture-only');
    const canvas = document.createElement('canvas'); canvas.width = 96; canvas.height = 128;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#2865dc'; ctx.fillRect(0, 0, 96, 128);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    await admin.handlePosterUpload(new File([blob], 'fixture.png', {type:'image/png'}), document.getElementById('status'), 'fixture');
  } finally { button.disabled = false; }
};
refresh();
</script>`;

const scripts = new Set(['/services/apiService.js', '/services/adminService.js', '/services/posterService.js']);
async function handle(req, res) {
    const origin = `http://${req.headers.host}`;
    const url = new URL(req.url, origin);
    if (url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }); return res.end(page); }
    if (scripts.has(url.pathname)) {
        res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
        return res.end(await readFile(new URL('..' + url.pathname, import.meta.url)));
    }
    if (url.pathname === '/stats') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(Object.fromEntries(hits))); }
    if (images.has(url.pathname)) {
        const image = images.get(url.pathname);
        const key = origin + url.pathname; hits.set(key, (hits.get(key) || 0) + 1);
        res.writeHead(200, { 'Content-Type': image.type, 'Cache-Control': 'public, max-age=172800', 'Access-Control-Allow-Origin': '*' });
        return res.end(image.bytes);
    }
    if (!['/admin/login', '/get-daily-data', '/upload-poster'].includes(url.pathname)) { res.writeHead(404); return res.end(); }
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const response = await worker.fetch(new Request(url, { method: req.method, headers: req.headers, ...(body.length ? { body } : {}) }), env);
    const text = (await response.text()).replaceAll('https://chunkplayer.barnaby.tv', origin);
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(text);
}
for (const port of [8977, 8978]) {
    http.createServer((req, res) => handle(req, res).catch(error => { console.error(error); res.writeHead(500); res.end('Fixture failed'); }))
        .listen(port, '127.0.0.1', () => console.log(`Isolated fixture: http://127.0.0.1:${port}`));
}
