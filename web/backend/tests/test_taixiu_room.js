const assert = require('assert');
const http = require('http');
const app = require('../app');
const db = require('../config/db');
const { signGameSessionToken } = require('../middleware/auth');
const economy = require('../services/economy');
const taixiuRoom = require('../services/taixiuRoom');

const TEST_PORT = 3197;
const TEST_UID_1 = '777777777777771';
const TEST_UID_2 = '777777777777772';
const TEST_THREAD = '1523319575522034';

function request(method, path, data = null, headers = {}) {
    return new Promise((resolve, reject) => {
        const payload = data ? JSON.stringify(data) : null;
        const reqHeaders = {
            'Content-Type': 'application/json',
            ...headers
        };
        if (payload) {
            reqHeaders['Content-Length'] = Buffer.byteLength(payload);
        }

        const req = http.request({
            hostname: '127.0.0.1',
            port: TEST_PORT,
            path,
            method,
            headers: reqHeaders
        }, (res) => {
            let body = '';
            res.on('data', chunk => body += chunk);
            res.on('end', () => {
                let parsed = null;
                try {
                    parsed = JSON.parse(body);
                } catch (_) {
                    parsed = body;
                }
                resolve({
                    status: res.statusCode,
                    headers: res.headers,
                    body: parsed
                });
            });
        });

        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

async function runTests() {
    console.log('🧪 ====================================================');
    console.log('🧪 BẮT ĐẦU KIỂM THỬ: TAIXIU MULTIPLAYER ROOM & SSE CHAT');
    console.log('🧪 ====================================================\n');

    let server;
    try {
        // 1. Tạo 2 tài khoản test
        console.log('🔹 1. Khởi tạo tài khoản test Player 1 và Player 2...');
        await db.run('DELETE FROM messenger_users WHERE psid IN (?, ?)', [TEST_UID_1, TEST_UID_2]);
        await db.run(
            `INSERT INTO messenger_users (thread_id, psid, name, credits, level, energy, max_energy)
             VALUES (?, ?, 'Player 1', 200000, 1, 100, 100)`,
            [TEST_THREAD, TEST_UID_1]
        );
        await db.run(
            `INSERT INTO messenger_users (thread_id, psid, name, credits, level, energy, max_energy)
             VALUES (?, ?, 'Player 2', 300000, 1, 100, 100)`,
            [TEST_THREAD, TEST_UID_2]
        );
        console.log('   ✅ Đã khởi tạo 2 tài khoản test.');

        // 2. Khởi động server test
        console.log(`\n🔹 2. Khởi chạy HTTP Server tại cổng ${TEST_PORT}...`);
        await new Promise((resolve) => {
            server = app.listen(TEST_PORT, () => {
                console.log(`   ✅ Test Server đã chạy tại: http://127.0.0.1:${TEST_PORT}`);
                resolve();
            });
        });

        const token1 = signGameSessionToken(TEST_UID_1, TEST_THREAD);
        const token2 = signGameSessionToken(TEST_UID_2, TEST_THREAD);

        // 3. Test Room State Machine & Place Bet
        console.log('\n🔹 3. Test Room State Machine & Place Bet...');
        const room = taixiuRoom.getOrCreateRoom(TEST_THREAD);
        assert(room, 'Phòng phải được khởi tạo');
        assert.strictEqual(room.threadID, TEST_THREAD);
        assert(['WAITING_BETS', 'ROLLING', 'SHOW_RESULT'].includes(room.phase));
        console.log('   ✅ getOrCreateRoom OK. Phase hiện tại:', room.phase);

        // Đảm bảo phòng ở phase WAITING_BETS để test đặt cược
        room.phase = 'WAITING_BETS';
        room.timeLeft = 30;

        // Player 1 cược TÀI 50,000 xu
        const betRes1 = await request('POST', '/api/game/taixiu/bet', {
            choice: 'tai',
            amount: 50000
        }, { 'Authorization': `Bearer ${token1}` });
        assert.strictEqual(betRes1.status, 200);
        assert.strictEqual(betRes1.body.success, true);
        assert.strictEqual(betRes1.body.totalTai, 50000);
        assert.strictEqual(betRes1.body.newBalance, 150000);
        console.log('   ✅ Player 1 cược TÀI 50k OK. Số dư mới:', betRes1.body.newBalance);

        // Player 2 cược XỈU 30,000 xu
        const betRes2 = await request('POST', '/api/game/taixiu/bet', {
            choice: 'xiu',
            amount: 30000
        }, { 'Authorization': `Bearer ${token2}` });
        assert.strictEqual(betRes2.status, 200);
        assert.strictEqual(betRes2.body.success, true);
        assert.strictEqual(betRes2.body.totalXiu, 30000);
        assert.strictEqual(betRes2.body.newBalance, 270000);
        console.log('   ✅ Player 2 cược XỈU 30k OK. Số dư mới:', betRes2.body.newBalance);

        // 4. Test Live Chat (POST /api/game/chat/send & GET /api/game/chat/history)
        console.log('\n🔹 4. Test Live Chat System...');
        const chatRes = await request('POST', '/api/game/chat/send', {
            message: 'Tất tay cửa Tài đi anh em ơi!'
        }, { 'Authorization': `Bearer ${token1}` });
        assert.strictEqual(chatRes.status, 200);
        assert.strictEqual(chatRes.body.success, true);
        assert.strictEqual(chatRes.body.chatItem.message, 'Tất tay cửa Tài đi anh em ơi!');
        assert.strictEqual(chatRes.body.chatItem.name, 'Player 1');
        console.log('   ✅ Gửi chat thành công:', chatRes.body.chatItem);

        const historyRes = await request('GET', '/api/game/chat/history', null, {
            'Authorization': `Bearer ${token1}`
        });
        assert.strictEqual(historyRes.status, 200);
        assert.strictEqual(historyRes.body.success, true);
        assert(Array.isArray(historyRes.body.messages));
        assert(historyRes.body.messages.length >= 2, 'Phải có tin nhắn chat + tin nhắn hệ thống cược 50k');
        console.log(`   ✅ Lịch sử chat có ${historyRes.body.messages.length} tin nhắn OK.`);

        // 5. Test SSE Connection (GET /api/game/taixiu/stream)
        console.log('\n🔹 5. Test SSE Stream Handshake & Init Event...');
        await new Promise((resolve, reject) => {
            const req = http.request({
                hostname: '127.0.0.1',
                port: TEST_PORT,
                path: '/api/game/taixiu/stream',
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${token1}`
                }
            }, (res) => {
                assert.strictEqual(res.statusCode, 200);
                assert.strictEqual(res.headers['content-type'], 'text/event-stream');
                console.log('   ✅ Header SSE: Content-Type text/event-stream OK');

                let receivedData = '';
                res.on('data', (chunk) => {
                    receivedData += chunk.toString();
                    if (receivedData.includes('event: init_room')) {
                        console.log('   ✅ Đã nhận event init_room qua SSE stream thành công!');
                        req.destroy(); // Đóng kết nối
                        resolve();
                    }
                });
            });
            req.on('error', (err) => {
                // Client destroy throws ECONNRESET which is expected when closing test
                if (err.code === 'ECONNRESET') resolve();
                else reject(err);
            });
            req.end();
        });

        // 6. Dọn dẹp dữ liệu test
        console.log('\n🔹 6. Dọn dẹp dữ liệu test...');
        await db.run('DELETE FROM messenger_users WHERE psid IN (?, ?)', [TEST_UID_1, TEST_UID_2]);
        console.log('   ✅ Đã xóa user test sạch sẽ.');

        console.log('\n🎉 ====================================================');
        console.log('🎉 TẤT CẢ CÁC BÀI TEST TAIXIU ROOM & SSE LIVE CHAT PASS 100%!');
        console.log('🎉 ====================================================\n');

    } catch (err) {
        console.error('❌ BÀI TEST THẤT BẠI:', err);
        process.exit(1);
    } finally {
        if (server) server.close();
        await db.close();
        process.exit(0);
    }
}

runTests();
