require('dotenv').config();

const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { D1Client } = require('../lib/d1-client');

const tables = ['users', 'sessions', 'categories', 'products', 'costs', 'activity', 'ai_threads', 'conversations'];
const d1 = new D1Client({
  accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
  databaseId: process.env.CLOUDFLARE_D1_DATABASE_ID,
  apiToken: process.env.CLOUDFLARE_API_TOKEN
});

async function importDatabase(sourcePath = path.join(__dirname, '..', 'data', 'lucro.sqlite')) {
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    const records = new Map();
    const counts = {};
    for (const table of tables) {
      const localColumns = source.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name);
      const remoteColumns = (await d1.all(`PRAGMA table_info(${table})`)).map(column => column.name);
      if (!localColumns.length || localColumns.join('|') !== remoteColumns.join('|')) {
        throw new Error(`Schema mismatch for ${table}; import stopped without changing D1.`);
      }
      const sortKey = localColumns.includes('id') ? 'id' : 'token';
      const rows = source.prepare(`SELECT * FROM ${table} ORDER BY ${sortKey}`).all();
      records.set(table, { columns: localColumns, rows });
      counts[table] = rows.length;
    }

    for (const table of tables) {
      const existing = await d1.first(`SELECT COUNT(*) AS count FROM ${table}`);
      if (Number(existing?.count) !== 0) {
        throw new Error(`D1 table ${table} is not empty; import stopped without changing D1.`);
      }
    }

    const statements = [];
    for (const table of tables) {
      const { columns, rows } = records.get(table);
      const placeholders = columns.map(() => '?').join(', ');
      const sql = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`;
      for (const row of rows) {
        statements.push({ sql, params: columns.map(column => row[column]) });
      }
    }
    if (statements.length) await d1.batch(statements);
    console.log(`Imported ${Object.values(counts).reduce((sum, count) => sum + count, 0)} records into D1: ${Object.entries(counts).map(([table, count]) => `${table}=${count}`).join(', ')}`);
  } finally {
    source.close();
  }
}

if (require.main === module) {
  if (process.argv[2] !== '--import') {
    console.error('Refusing to import without explicit confirmation. Run: node scripts/import-d1.js --import [source.sqlite]');
    process.exitCode = 2;
  } else {
    importDatabase(process.argv[3]).catch(() => {
      console.error('D1 import failed. The source SQLite file was left unchanged; check the schema and D1 connection before retrying.');
      process.exitCode = 1;
    });
  }
}

module.exports = { importDatabase };
