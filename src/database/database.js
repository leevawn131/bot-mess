const path = require('path');
const fs = require('fs');
const sqlite3 = require('sqlite3').verbose();

const DB_PATH = path.resolve(__dirname, '../../runtime/social_engine.sqlite');

class Database {
    constructor() {
        this.db = null;
        this._initPromise = null;
    }

    /**
     * Đảm bảo cơ sở dữ liệu đã được kết nối và tải schema trước khi thực thi truy vấn
     */
    ensureInit() {
        if (this.db) return Promise.resolve();
        if (this._initPromise) return this._initPromise;
        this._initPromise = this.init().catch(err => {
            this._initPromise = null;
            throw err;
        });
        return this._initPromise;
    }

    init() {
        if (this.db) return Promise.resolve();
        if (this._initPromise) return this._initPromise;
        this._initPromise = new Promise((resolve, reject) => {
            const dir = path.dirname(DB_PATH);
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }

            this.db = new sqlite3.Database(DB_PATH, (err) => {
                if (err) {
                    this._initPromise = null;
                    return reject(err);
                }
                // Enforce Foreign Keys, WAL mode & Concurrency settings
                this.db.run('PRAGMA journal_mode = WAL;');
                this.db.run('PRAGMA busy_timeout = 5000;');
                this.db.run('PRAGMA synchronous = NORMAL;');
                this.db.run('PRAGMA foreign_keys = ON;');
                this.db.run('PRAGMA cache_size = -2000;');
                this.db.run('PRAGMA temp_store = MEMORY;', () => {
                    this.loadSchema()
                        .then(() => {
                            this._initPromise = null;
                            resolve();
                        })
                        .catch(err => {
                            this._initPromise = null;
                            reject(err);
                        });
                });
            });
        });
        return this._initPromise;
    }

    loadSchema() {
        return new Promise((resolve, reject) => {
            const schemaPath = path.resolve(__dirname, 'schema/schema.sql');
            if (!fs.existsSync(schemaPath)) {
                return resolve();
            }
            const sql = fs.readFileSync(schemaPath, 'utf8');
            this.db.exec(sql, (err) => {
                if (err) return reject(err);
                this.db.all('PRAGMA table_info(conversation_history);', (pragmaErr, cols) => {
                    if (pragmaErr) return reject(pragmaErr);
                    const hasThreadId = Array.isArray(cols) && cols.some(c => c.name === 'thread_id');
                    const createIdxSql = 'CREATE INDEX IF NOT EXISTS idx_conv_char_thread_user_time ON conversation_history (character_uid, thread_id, user_uid, created_at);';
                    if (hasThreadId) {
                        this.db.run(createIdxSql, (idxErr) => idxErr ? reject(idxErr) : resolve());
                    } else {
                        this.db.run("ALTER TABLE conversation_history ADD COLUMN thread_id TEXT DEFAULT '';", (alterErr) => {
                            if (alterErr && !String(alterErr.message || '').includes('duplicate column')) {
                                return reject(alterErr);
                            }
                            this.db.run(createIdxSql, (idxErr) => idxErr ? reject(idxErr) : resolve());
                        });
                    }
                });
            });
        });
    }

    async run(sql, params = []) {
        await this.ensureInit();
        return new Promise((resolve, reject) => {
            this.db.run(sql, params, function (err) {
                if (err) return reject(err);
                resolve({ lastID: this.lastID, changes: this.changes });
            });
        });
    }

    async get(sql, params = []) {
        await this.ensureInit();
        return new Promise((resolve, reject) => {
            this.db.get(sql, params, (err, row) => {
                if (err) return reject(err);
                resolve(row || null);
            });
        });
    }

    async all(sql, params = []) {
        await this.ensureInit();
        return new Promise((resolve, reject) => {
            this.db.all(sql, params, (err, rows) => {
                if (err) return reject(err);
                resolve(rows || []);
            });
        });
    }

    async exec(sql) {
        await this.ensureInit();
        return new Promise((resolve, reject) => {
            this.db.exec(sql, (err) => {
                if (err) return reject(err);
                resolve();
            });
        });
    }

    async beginTransaction() {
        await this.ensureInit();
        await this.exec('BEGIN TRANSACTION;');
    }

    async commitTransaction() {
        await this.ensureInit();
        await this.exec('COMMIT;');
    }

    async rollbackTransaction() {
        await this.ensureInit();
        await this.exec('ROLLBACK;');
    }

    close() {
        return new Promise((resolve, reject) => {
            if (!this.db) {
                this._initPromise = null;
                return resolve();
            }
            this.db.close((err) => {
                this.db = null;
                this._initPromise = null;
                if (err) return reject(err);
                resolve();
            });
        });
    }
}

const dbInstance = new Database();
module.exports = dbInstance;
