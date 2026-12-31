'use strict';
// Reads the hosted configuration from environment variables (set in the Netlify dashboard, never in code).
//   MONGODB_URI   required  MongoDB Atlas connection string
//   MONGODB_DB    optional  database name (default gym_manager)
//   SETUP_KEY     required for first-run owner creation (>= 12 characters)
//   APP_TIMEZONE  optional  IANA zone used for dates / the 10th-of-month reminder (default Asia/Kolkata)
const { MongoStore } = require('./store');
const { handleRequest, runReminderJob } = require('./handle');

const MIN_SETUP_KEY = 12;
let cached;

function get(env = process.env) {
  process.env.TZ = env.APP_TIMEZONE || 'Asia/Kolkata'; // the app uses local-time date getters
  if (!cached) {
    const key = env.SETUP_KEY;
    cached = {
      store: new MongoStore({ uri: env.MONGODB_URI, dbName: env.MONGODB_DB || 'gym_manager' }),
      // null disables account creation until a sufficiently long key is configured
      setupKey: key && key.length >= MIN_SETUP_KEY ? key : null,
    };
  }
  return { ...cached, handleRequest, runReminderJob };
}

module.exports = { get };
