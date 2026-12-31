'use strict';
// Free phone notifications for the owner through ntfy (https://ntfy.sh).
// The owner installs the ntfy app and subscribes to the secret topic named in the NTFY_TOPIC environment variable.
// Anyone who knows the topic can read it, so it must be long and random (16+ characters).
const TOPIC = /^[A-Za-z0-9_-]{16,64}$/;

/** Never throws: a failed notification must not break the request that triggered it. */
async function pushToOwner(title, message, env = process.env) {
  const topic = env.NTFY_TOPIC;
  if (!topic) return { status: 'skipped' };
  if (!TOPIC.test(topic)) {
    console.error(JSON.stringify({ level: 'warn', msg: 'NTFY_TOPIC ignored: it must be 16-64 letters, digits, _ or -' }));
    return { status: 'skipped' };
  }
  try {
    const res = await fetch('https://ntfy.sh/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic, title, message, tags: ['muscle'], priority: 5 }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { status: 'sent' };
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', msg: 'owner push notification failed', error: e.message }));
    return { status: 'failed' };
  }
}

module.exports = { pushToOwner };
