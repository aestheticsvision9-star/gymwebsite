// All /api/* traffic. The app itself lives in server/ and cloud/; this file only adapts Netlify's Request/Response.
import { MongoClient } from 'mongodb';
import initSqlJs from 'sql.js';
import deps from '../../cloud/deps.js';
import runtime from '../../cloud/runtime.js';

deps.provide({ MongoClient, initSqlJs });

export const config = { path: '/api/*' };

const fail = (status, message) =>
  new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

export default async (request, context) => {
  try {
    const { store, setupKey, handleRequest } = runtime.get();
    const url = new URL(request.url);
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    const r = await handleRequest(store, {
      method: request.method,
      url: url.pathname + url.search,
      headers: Object.fromEntries(request.headers),
      body: hasBody ? Buffer.from(await request.arrayBuffer()) : null,
      ip: context.ip,
    }, { setupKey });
    return new Response(r.body, { status: r.status, headers: r.headers });
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', msg: 'api function failed', error: e?.name, detail: e?.message }));
    return fail(500, 'Something went wrong');
  }
};
