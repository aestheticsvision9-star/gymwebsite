'use strict';
// Local run of the hosted app: same pipeline as the Netlify function, same MongoDB data.
//   MONGODB_URI=... npm start        (or put the variables in a .env file, see .env.example)
const http = require('node:http');
const path = require('node:path');
const runtime = require('../cloud/runtime');
const { makeStatic } = require('./app');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1'; // loopback only unless explicitly configured
const MAX_BODY = 256 * 1024;
const REMINDER_CHECK_MS = 10 * 60 * 1000;

const { store, handleRequest, runReminderJob } = runtime.get();
// open on localhost unless a SETUP_KEY (12+ characters) is configured
const setupKey = process.env.SETUP_KEY && process.env.SETUP_KEY.length >= 12 ? process.env.SETUP_KEY : undefined;
const secureCookies = process.env.SECURE_COOKIES === '1'; // set behind an HTTPS proxy
const serveStatic = makeStatic(path.join(__dirname, '..', 'public'));

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    if (!req.url.startsWith('/api/')) return serveStatic(req, res);
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const r = await handleRequest(store, {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: hasBody ? await readBody(req) : null,
      ip: req.socket.remoteAddress,
    }, { setupKey, secureCookies });
    res.writeHead(r.status, r.headers);
    return res.end(r.body);
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', msg: 'request failed', error: e?.name, detail: e?.message }));
    res.writeHead(e?.status === 413 ? 413 : 500, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ error: e?.status === 413 ? 'Request too large' : 'Something went wrong' }));
  }
});
server.requestTimeout = 30000;
server.headersTimeout = 15000;
server.listen(PORT, HOST, () => {
  console.log(JSON.stringify({ level: 'info', msg: 'gym manager running', url: `http://${HOST}:${PORT}` }));
});

// the hosted version does this with an hourly Netlify function
const tick = () => runReminderJob(store).catch((e) =>
  console.error(JSON.stringify({ level: 'error', msg: 'scheduler failure', error: e?.name, detail: e?.message })));
setTimeout(tick, 5000).unref();
setInterval(tick, REMINDER_CHECK_MS).unref();

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
