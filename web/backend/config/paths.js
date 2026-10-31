const path = require('path');
const fs = require('fs');

/**
 * Universal Absolute Path Resolver for DarkWin Web Game Backend
 * Strict enforcement of AGENTS.md Rule 2: All paths MUST be anchored with path.resolve(__dirname, ...)
 */

// Bot root: /home/leevawn/bot-loz/bot-mess
const BOT_ROOT = path.resolve(__dirname, '../../..');

// SQLite database: prioritize runtime/bot.db
const RUNTIME_DB_PATH = path.resolve(BOT_ROOT, 'runtime/bot.db');
const ROOT_DB_PATH = path.resolve(BOT_ROOT, 'bot.db');

// Resolve actual database file
let DB_PATH = RUNTIME_DB_PATH;
if (!fs.existsSync(RUNTIME_DB_PATH) && fs.existsSync(ROOT_DB_PATH)) {
    DB_PATH = ROOT_DB_PATH;
}

// Ensure directory exists
const dbDir = path.dirname(DB_PATH);
if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
}

// Web & Frontend directories
const WEB_ROOT = path.resolve(__dirname, '../..');
const BACKEND_ROOT = path.resolve(__dirname, '..');
const FRONTEND_ROOT = path.resolve(WEB_ROOT, 'frontend');
const FRONTEND_DIST = path.resolve(FRONTEND_ROOT, 'dist');

module.exports = {
    BOT_ROOT,
    DB_PATH,
    WEB_ROOT,
    BACKEND_ROOT,
    FRONTEND_ROOT,
    FRONTEND_DIST
};
