const path = require("path");
const { execute } = require(path.resolve(__dirname, "./database"));

let schemaReady = false;
let schemaPromise = null;

/**
 * Đảm bảo các bảng SQLite cho Dragon Traveler được khởi tạo trong runtime/bot.db
 */
async function ensureDragonSchema() {
  if (schemaReady) return;
  if (schemaPromise) return schemaPromise;

  schemaPromise = (async () => {
    await execute(`
      CREATE TABLE IF NOT EXISTS dragon_codes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code_key TEXT UNIQUE NOT NULL,
        code TEXT NOT NULL,
        post_id TEXT NULL,
        post_title TEXT NULL,
        post_url TEXT NULL,
        posted_at INTEGER NOT NULL DEFAULT 0,
        source TEXT DEFAULT 'facebook',
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await execute(`
      CREATE INDEX IF NOT EXISTS idx_dragon_codes_posted_at
      ON dragon_codes (posted_at DESC, id DESC)
    `);

    await execute(`
      CREATE TABLE IF NOT EXISTS dragon_servers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        server_key TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        region TEXT NOT NULL,
        launch_date TEXT NOT NULL,
        launch_ts INTEGER NOT NULL DEFAULT 0,
        source TEXT DEFAULT 'manual',
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await execute(`
      CREATE INDEX IF NOT EXISTS idx_dragon_servers_launch_ts
      ON dragon_servers (launch_ts DESC, id DESC)
    `);

    await execute(`
      CREATE TABLE IF NOT EXISTS dragon_sync_meta (
        key TEXT PRIMARY KEY,
        last_sync_at INTEGER NOT NULL DEFAULT 0,
        last_mode TEXT NULL,
        last_error TEXT NULL,
        auth_backoff_until INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    schemaReady = true;
  })();

  try {
    await schemaPromise;
  } finally {
    schemaPromise = null;
  }
}

module.exports = { ensureDragonSchema };
