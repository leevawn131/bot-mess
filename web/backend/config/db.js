const sqlite3 = require('sqlite3').verbose();
const { DB_PATH } = require('./paths');

let dbInstance = null;

/**
 * Initialize and get SQLite database connection with WAL mode
 */
function getDatabase() {
    if (dbInstance) {
        return dbInstance;
    }

    dbInstance = new sqlite3.Database(DB_PATH, (err) => {
        if (err) {
            console.error('❌ [Web DB] Không thể mở cơ sở dữ liệu SQLite:', err.message);
        } else {
            console.log('✅ [Web DB] Đã kết nối cơ sở dữ liệu SQLite tại:', DB_PATH);
            // Cấu hình tối ưu hóa SQLite cho high concurrency & low-resource VPS (1 vCPU / 2GB RAM)
            dbInstance.run('PRAGMA journal_mode = WAL;');
            dbInstance.run('PRAGMA busy_timeout = 5000;');
            dbInstance.run('PRAGMA synchronous = NORMAL;');
            dbInstance.run('PRAGMA foreign_keys = ON;');
            dbInstance.run('PRAGMA cache_size = -2000;'); // ~2MB RAM cache
            dbInstance.run('PRAGMA temp_store = MEMORY;');

            // Tự động khởi tạo bảng web_accounts nếu chưa tồn tại
            dbInstance.run(`
                CREATE TABLE IF NOT EXISTS web_accounts (
                    psid TEXT PRIMARY KEY,
                    password_hash TEXT NOT NULL,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                );
            `, (tableErr) => {
                if (tableErr) {
                    console.error('❌ [Web DB] Lỗi khởi tạo bảng web_accounts:', tableErr.message);
                }
            });
        }
    });

    return dbInstance;
}

/**
 * Execute single row query (SELECT ... LIMIT 1)
 */
function get(sql, params = []) {
    const db = getDatabase();
    return new Promise((resolve, reject) => {
        db.get(sql, params, (err, row) => {
            if (err) return reject(err);
            resolve(row || null);
        });
    });
}

/**
 * Execute multi-row query (SELECT ...)
 */
function all(sql, params = []) {
    const db = getDatabase();
    return new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => {
            if (err) return reject(err);
            resolve(rows || []);
        });
    });
}

/**
 * Execute modification query (INSERT, UPDATE, DELETE)
 */
function run(sql, params = []) {
    const db = getDatabase();
    return new Promise((resolve, reject) => {
        db.run(sql, params, function (err) {
            if (err) return reject(err);
            resolve({
                changes: this.changes || 0,
                lastID: this.lastID || 0
            });
        });
    });
}

/**
 * Health check for SQLite database
 */
async function healthCheck() {
    try {
        const row = await get('SELECT 1 AS ok');
        return { healthy: !!row && row.ok === 1, path: DB_PATH };
    } catch (err) {
        return { healthy: false, error: err.message, path: DB_PATH };
    }
}

/**
 * Close database connection
 */
function close() {
    return new Promise((resolve, reject) => {
        if (dbInstance) {
            dbInstance.close((err) => {
                if (err) return reject(err);
                dbInstance = null;
                console.log('🔒 [Web DB] Đã đóng kết nối SQLite database');
                resolve();
            });
        } else {
            resolve();
        }
    });
}

module.exports = {
    getDatabase,
    get,
    all,
    run,
    healthCheck,
    close,
    DB_PATH
};
