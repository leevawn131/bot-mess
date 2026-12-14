const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
const http = require('http');
const app = require('./app');
const db = require('./config/db');
const { DB_PATH } = require('./config/paths');
const taixiuRoom = require('./services/taixiuRoom');
const baucuaRoom = require('./services/baucuaRoom');

// [SEC-02] Tách riêng WEB_PORT (mặc định 3001) để không xung đột với PORT=3000 của Messenger Bot
const PORT = parseInt(process.env.WEB_PORT || '3001', 10);
const HOST = process.env.WEB_HOST || '0.0.0.0';

// Khởi tạo kết nối SQLite WAL
db.getDatabase();

const server = http.createServer(app);

server.listen(PORT, HOST, () => {
    console.log(`====================================================`);
    console.log(`🚀 [DarkWin Web Game Backend] Đang chạy tại: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    console.log(`📁 Database Path: ${DB_PATH}`);
    console.log(`⚡ Mode: SQLite WAL High-Concurrency Enabled`);
    console.log(`====================================================`);
});

// Xử lý đóng kết nối an toàn khi tắt tiến trình (Graceful Shutdown)
async function gracefulShutdown(signal) {
    console.log(`\n🛑 [Shutdown] Nhận tín hiệu ${signal}. Đang đóng Web Backend an toàn...`);
    try {
        if (typeof taixiuRoom.shutdownAllRooms === 'function') taixiuRoom.shutdownAllRooms();
        if (typeof baucuaRoom.shutdownAllRooms === 'function') baucuaRoom.shutdownAllRooms();
    } catch (_) {}
    server.close(async () => {
        console.log('🚪 [HTTP Server] Đã dừng tiếp nhận kết nối mới.');
        await db.close();
        console.log('✅ [Shutdown] Hoàn tất tắt Web Backend.');
        process.exit(0);
    });

    // Ép buộc thoát nếu vượt quá 5s
    setTimeout(() => {
        console.error('⚠️ [Shutdown] Quá thời gian chờ, buộc dừng tiến trình.');
        process.exit(1);
    }, 5000);
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

module.exports = server;
