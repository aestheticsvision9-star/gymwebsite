'use strict';
// Minimal stand-ins for Node's request/response objects so the existing handler (server/app.js)
// can run unchanged inside a serverless function.
const { Readable } = require('node:stream');

/** @param {{method: string, url: string, headers: object, body?: Buffer|null, ip?: string}} r */
function fakeReq(r) {
  const body = r.body && r.body.length ? [r.body] : [];
  const req = Readable.from(body, { objectMode: false });
  req.method = r.method;
  req.url = r.url;
  req.headers = Object.fromEntries(Object.entries(r.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  req.socket = { remoteAddress: r.ip || 'unknown' };
  return req;
}

function fakeRes() {
  const headers = {};
  let status = 200;
  let resolve;
  const done = new Promise((r) => { resolve = r; });
  return {
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    writeHead(s, h = {}) {
      status = s;
      for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v;
    },
    end(body) {
      const buf = body === undefined || body === null ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(String(body));
      resolve({ status, headers: { ...headers }, body: buf });
    },
    done,
  };
}

module.exports = { fakeReq, fakeRes };
