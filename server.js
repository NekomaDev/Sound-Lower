import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('.', import.meta.url));
const songs = join(root, 'songs');
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const encoders = spawnSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout || '';
const formats = {
  mp3: { encoder: 'libmp3lame', ext: 'mp3', mime: 'audio/mpeg', rates: [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] },
  opus: { encoder: 'libopus', ext: 'opus', mime: 'audio/ogg', rates: [6, 8, 10, 12, 16, 20, 24, 32, 48, 64, 96, 128] },
  amr: { encoder: 'libopencore_amrnb', ext: 'amr', mime: 'audio/amr', rates: [4.75, 5.15, 5.9, 6.7, 7.4, 7.95, 10.2, 12.2] }
};
const available = Object.entries(formats).filter(([, format]) => encoders.includes(format.encoder)).map(([key]) => key);
const assets = {
  '/': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'],
  '/processor.js': ['processor.js', 'text/javascript'],
  '/render.js': ['render.js', 'text/javascript'],
  '/translations.json': ['translations.json', 'application/json']
};
const maxBytes = 256 * 1024 * 1024;
const allowed = /\.(mp3|wav|ogg|opus|m4a|aac|flac|aiff?|amr|wma|webm|mp4)$/i;

async function listSongs() {
  return (await readdir(songs, { withFileTypes: true }))
    .filter(entry => entry.isFile() && allowed.test(entry.name))
    .map(entry => entry.name).sort((a, b) => a.localeCompare(b, 'en'));
}

function transcode(input, response, args, mime) {
  const child = spawn(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'pipe',
    '-i', 'pipe:0', '-map', '0:a:0', '-map_metadata', '-1', '-vn', '-sn', ...args, 'pipe:1'
  ], { windowsHide: true });
  let diagnostics = '';
  let ended = false;
  const fail = (status, message) => {
    if (ended) return;
    ended = true;
    child.kill();
    input.resume();
    if (response.headersSent) response.destroy();
    else response.writeHead(status).end(message);
  };
  let bytes = 0;
  input.on('data', chunk => {
    bytes += chunk.length;
    if (bytes > maxBytes) fail(413, 'The file exceeds 256 MiB.');
  });
  input.on('error', () => fail(400, 'Could not read the audio.'));
  child.stdin.on('error', () => {});
  child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-2000); });
  child.on('error', () => fail(503, 'FFmpeg is unavailable.'));
  response.on('close', () => { if (!response.writableFinished) child.kill(); });
  child.stdout.once('data', () => { if (!ended) response.writeHead(200, { 'Content-Type': mime }); });
  child.on('close', code => {
    if (ended) return;
    if (code === 0 && response.headersSent) response.end();
    else fail(422, 'FFmpeg could not process the audio. ' + diagnostics.trim());
  });
  input.pipe(child.stdin);
  child.stdout.pipe(response, { end: false });
}

const port = Number(process.env.PORT || 4173);
const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  try {
    const url = new URL(req.url, 'http://localhost');
    const { pathname, searchParams } = url;
    if (req.method === 'GET' && Object.hasOwn(assets, pathname)) {
      const [file, type] = assets[pathname];
      res.setHeader('Content-Type', type + '; charset=utf-8');
      return await pipeline(createReadStream(join(root, 'public', file)), res);
    }
    if (req.method === 'GET' && pathname === '/api/library') {
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        songs: await listSongs(), ffmpeg: Boolean(encoders),
        formats: Object.fromEntries(available.map(key => [key, formats[key].rates]))
      }));
    }
    if (req.method === 'GET' && pathname === '/api/song') {
      const name = searchParams.get('name');
      if (!(await listSongs()).includes(name)) return res.writeHead(404).end('Track not found.');
      const path = join(songs, name);
      if ((await stat(path)).size > maxBytes) return res.writeHead(413).end('The file exceeds 256 MiB.');
      res.setHeader('Content-Type', 'application/octet-stream');
      return await pipeline(createReadStream(path), res);
    }
    if (req.method === 'POST' && ['/api/decode', '/api/encode'].includes(pathname)) {
      if (req.headers['sec-fetch-site'] === 'cross-site') return res.writeHead(403).end();
      if (!encoders) return res.writeHead(503).end('FFmpeg is unavailable.');
      if (Number(req.headers['content-length']) > maxBytes) return res.writeHead(413).end('The file exceeds 256 MiB.');
      if (pathname === '/api/decode') return transcode(req, res, ['-ar', '48000', '-ac', '2', '-f', 'wav'], 'audio/wav');
      const key = searchParams.get('codec');
      const rate = Number(searchParams.get('rate'));
      if (!available.includes(key) || !formats[key].rates.includes(rate)) return res.writeHead(400).end('Invalid codec or bitrate.');
      const format = formats[key];
      const args = ['-c:a', format.encoder, '-b:a', String(Math.round(rate * 1000)), '-f', format.ext === 'opus' ? 'ogg' : format.ext];
      if (key === 'amr') args.push('-ar', '8000', '-ac', '1');
      if (key === 'mp3') args.push('-ar', rate === 8 ? '16000' : '24000', '-write_xing', '0');
      if (key === 'opus') args.push('-vbr', 'off');
      return transcode(req, res, args, format.mime);
    }
    res.writeHead(404).end('Page not found.');
  } catch (error) {
    if (!res.headersSent && !res.destroyed) res.writeHead(500).end('Could not read the file.');
    else res.destroy();
    console.error(error.message);
  }
});

server.on('error', error => {
  if (error.code === 'EADDRINUSE' && !process.env.PORT) {
    console.log(`Port ${port} is busy. Choosing an available port…`);
    server.listen(0, '127.0.0.1');
    return;
  }
  console.error(`Could not start Sound Lower on port ${port} (${error.code || error.message}).`);
  process.exitCode = 1;
});

server.once('listening', () => {
  console.log(`Sound Lower → http://127.0.0.1:${server.address().port}`);
});
server.listen(port, '127.0.0.1');
