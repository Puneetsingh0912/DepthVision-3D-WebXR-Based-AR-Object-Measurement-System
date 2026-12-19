// Read-only check: lists SQLite tables and row counts. Does not modify data.
// FIX: database.cjs exports { database, ... }; the old script called db.prepare() and crashed.
const { database, databasePath } = require('../database.cjs');
const tables = database.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all();
console.log('Database:', databasePath);
for (const { name } of tables) {
  const { n } = database.prepare(`SELECT COUNT(*) AS n FROM "${name.replace(/"/g, '""')}"`).get();
  console.log(`  ${name}: ${n} rows`);
}
database.close();
