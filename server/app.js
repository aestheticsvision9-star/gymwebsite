'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { HttpError, str } = require('./util');
const auth = require('./auth');
const { setSetting } = require('./settings');

// literal require() calls so bundlers (Netlify) can see every route file
const ROUTE_MODULES = [
  require('./routes/members'), require('./routes/billing'), require('./routes/store'), require('./routes/misc'), require('./routes/signups'),
];

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.png': 'image/png',
  '.webmanifest': 'application/manifest+json', '.webp': 'image/webp', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
    "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

// The public website also shows a Google map and (optionally) Instagram post embeds, so it needs frame-src.
// Keep in sync with the "/" header rule in netlify.toml. The admin pages and the API keep the strict policy above.
const PUBLIC_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; " +
  "frame-src https://www.google.com https://www.instagram.com; object-src 'none'; base-uri 'none'; " +
  "frame-ancestors 'none'; form-action 'self'";

const MAX_BODY = 256 * 1024;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new HttpError(413, 'Request too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {});
      } catch { reject(new HttpError(400, 'Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

const json = (res, status, obj) =>
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' });

/** Serves the files in `publicDir` (GET/HEAD only). Used by the local server; Netlify serves them itself. */
function makeStatic(publicDir) {
  return (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch { return send(res, 400, 'Bad request'); }
    let file = path.join(publicDir, path.normalize(pathname));
    const inside = (f) => f === publicDir || f.startsWith(publicDir + path.sep);
    if (inside(file) && fs.existsSync(file) && fs.statSync(file).isDirectory()) {
      if (!pathname.endsWith('/')) return send(res, 301, '', { Location: `${pathname}/` });
      file = path.join(file, 'index.html');
    }
    if (!inside(file) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    const isAdmin = pathname === '/admin' || pathname.startsWith('/admin/');
    return send(res, 200, fs.readFileSync(file), {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      ...(isAdmin ? {} : { 'Content-Security-Policy': PUBLIC_CSP }),
    });
  };
}

/** Raw (non-JSON) responses such as CSV downloads */
class Raw {
  constructor(body, type, headers = {}) { Object.assign(this, { body, type, headers }); }
}

/**
 * setupKey: undefined = first-run account creation is open (local use);
 *           string    = the setup form must supply this key (hosted use);
 *           null      = account creation is disabled until a key is configured.
 */
function createApp(db, {
  clock = () => new Date(), publicDir = path.join(__dirname, '..', 'public'), secureCookies = false,
  limiter = auth.makeLimiter(), setupKey, notifier,
} = {}) {
  const routes = [];

  const add = (method, pattern, handler, opts = {}) => {
    const keys = [];
    const rx = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, rx, keys, handler, public: Boolean(opts.public) });
  };
  const router = {
    get: (p, h, o) => add('GET', p, h, o),
    post: (p, h, o) => add('POST', p, h, o),
    put: (p, h, o) => add('PUT', p, h, o),
    delete: (p, h, o) => add('DELETE', p, h, o),
  };

  // ---- auth routes ----
  const userCount = () => db.prepare('SELECT COUNT(*) AS c FROM users').get().c;

  router.get('/api/auth/status', ({ user }) => ({
    setup_required: userCount() === 0,
    setup_key_required: setupKey !== undefined,
    user: user ? { username: user.username } : null,
  }), { public: true });

  router.post('/api/auth/setup', ({ body, res }) => {
    if (userCount() > 0) throw new HttpError(403, 'Setup already completed');
    if (setupKey === null) throw new HttpError(503, 'Setup is disabled until SETUP_KEY is configured on the server');
    if (setupKey !== undefined && !auth.safeEqual(str(body, 'setup_key', { required: true, max: 200, label: 'Setup key' }), setupKey)) {
      throw new HttpError(403, 'Setup key is incorrect');
    }
    const username = str(body, 'username', { required: true, min: 3, max: 40, label: 'Username' });
    const password = str(body, 'password', { required: true, min: 10, max: 200, label: 'Password' });
    const gym = str(body, 'gym_name', { max: 80 });
    const r = db.prepare('INSERT INTO users(username, pass_hash, created_at) VALUES (?,?,?)')
      .run(username, auth.hashPassword(password), new Date().toISOString());
    if (gym) setSetting(db, 'gym_name', gym);
    res.setHeader('Set-Cookie', auth.cookieHeader(auth.createSession(db, Number(r.lastInsertRowid)), { secure: secureCookies }));
    return { ok: true };
  }, { public: true });

  router.post('/api/auth/login', ({ body, res, ip }) => {
    if (!limiter.check(ip)) throw new HttpError(429, 'Too many attempts. Try again later.');
    const username = str(body, 'username', { required: true, max: 40 });
    const password = str(body, 'password', { required: true, max: 200 });
    const u = db.prepare('SELECT id, pass_hash FROM users WHERE username = ?').get(username);
    // always run a hash comparison so response time does not reveal whether the user exists
    const ok = u ? auth.verifyPassword(password, u.pass_hash) : (auth.verifyPassword(password, 'scrypt$00$00'), false);
    if (!ok) { limiter.fail(ip); throw new HttpError(401, 'Invalid username or password'); }
    limiter.reset(ip);
    res.setHeader('Set-Cookie', auth.cookieHeader(auth.createSession(db, u.id), { secure: secureCookies }));
    return { ok: true };
  }, { public: true });

  router.post('/api/auth/logout', ({ user, res }) => {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(auth.sha256(user.token));
    res.setHeader('Set-Cookie', auth.clearCookie(secureCookies));
    return { ok: true };
  });

  router.post('/api/auth/password', ({ user, body }) => {
    const current = str(body, 'current_password', { required: true, max: 200 });
    const next = str(body, 'new_password', { required: true, min: 10, max: 200, label: 'New password' });
    const row = db.prepare('SELECT pass_hash FROM users WHERE id = ?').get(user.id);
    if (!auth.verifyPassword(current, row.pass_hash)) throw new HttpError(400, 'Current password is incorrect');
    db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(auth.hashPassword(next), user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(user.id, auth.sha256(user.token));
    return { ok: true };
  });

  for (const register of ROUTE_MODULES) register(router, { db, clock, Raw, notifier });

  const serveStatic = makeStatic(publicDir);

  async function handler(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname;
      if (!pathname.startsWith('/api/')) return serveStatic(req, res);
      const route = routes.map((r) => {
        const m = r.method === req.method && r.rx.exec(pathname);
        return m ? { r, m } : null;
      }).find(Boolean);
      if (!route) return json(res, 404, { error: 'Not found' });

      const user = auth.sessionUser(db, req);
      if (!route.r.public && !user) return json(res, 401, { error: 'Please sign in' });

      let body = {};
      if (req.method !== 'GET') {
        // CSRF defence in depth on top of SameSite=Strict: custom header forces a CORS preflight
        if (req.headers['x-requested-with'] !== 'gym-ui') throw new HttpError(403, 'Forbidden');
        body = await readBody(req);
      }
      const params = {};
      route.r.keys.forEach((k, i) => { params[k] = decodeURIComponent(route.m[i + 1]); });
      const query = Object.fromEntries(url.searchParams);
      const result = await route.r.handler({
        db, req, res, body, params, query, user, now: clock, ip: req.socket.remoteAddress || 'unknown',
      });
      if (result instanceof Raw) return send(res, 200, result.body, { 'Content-Type': result.type, ...result.headers });
      return json(res, 200, result ?? { ok: true });
    } catch (e) {
      if (e instanceof HttpError) return json(res, e.status, { error: e.message });
      if (e && /UNIQUE constraint/.test(e.message)) return json(res, 409, { error: 'That value already exists' });
      console.error(JSON.stringify({ level: 'error', msg: 'unhandled request error', error: e?.message, stack: e?.stack }));
      return json(res, 500, { error: 'Something went wrong' });
    }
  }

  return { handler };
}

module.exports = { createApp, makeStatic, Raw };
