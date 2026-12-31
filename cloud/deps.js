'use strict';
// Third-party drivers are imported statically by the Netlify function entry files (so the bundler can see and
// ship them) and handed over here. Tests and local runs fall back to a normal require().
const provided = {};

module.exports = {
  provide: (deps) => Object.assign(provided, deps),
  mongoClient: () => provided.MongoClient || require('mongodb').MongoClient,
  initSqlJs: () => provided.initSqlJs || require('sql.js'),
};
