// Runs hourly on the production deploy. The app decides whether it is time (reminder day/hour in Settings,
// once per month) and queues the reminder messages; the owner then taps Send on the Messages page.
import { MongoClient } from 'mongodb';
import initSqlJs from 'sql.js';
import deps from '../../cloud/deps.js';
import runtime from '../../cloud/runtime.js';

deps.provide({ MongoClient, initSqlJs });

export const config = { schedule: '@hourly' };

export default async () => {
  try {
    const { store, runReminderJob } = runtime.get();
    await runReminderJob(store);
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', msg: 'scheduled reminders failed', error: e?.name, detail: e?.message }));
  }
};
