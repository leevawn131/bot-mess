const assert = require('assert');
const http = require('http');
const app = require('../app');
const db = require('../config/db');
const { signGameSessionToken } = require('../middleware/auth');
const economy = require('../services/economy');
const baucuaRoom = require('../services/baucuaRoom');

const TEST_PORT = 3196;
const TEST_UID_1 = '666666666666661';
const TEST_UID_2 = '666666666666662';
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
    console.log('🧪 BẮT ĐẦU KIỂM THỬ: BAUCUA MULTIPLAYER ROOM & SSE');
    console.log('🧪 ====================================================\n');

    let server;
    try {
        // 1. Tạo 2 tài khoản test
        console.log('🔹 1. Khởi tạo tài khoản test Player 1 và Player 2...');
        await db.run('DELETE FROM messenger_users WHERE psid IN (?, ?)', [TEST_UID_1, TEST_UID_2]);
        await db.run(
            `INSERT INTO messenger_users (thread_id, psid, name, credits, level, energy, max_energy)
             VALUES (?, ?, 'BC Player 1', 300000, 1, 100, 100)`,
            [TEST_THREAD, TEST_UID_1]
        );
        await db.run(
            `INSERT INTO messenger_users (thread_id, psid, name, credits, level, energy, max_energy)
             VALUES (?, ?, 'BC Player 2', 400000, 1, 100, 100)`,
            [TEST_THREAD, TEST_UID_2]
        );
        console.log('   ✅ Đã khởi tạo 2 tài khoản test.');

        // 2. Khởi chạy server test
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
        console.log('\n🔹 3. Test Baucua Room State Machine & Place Bet...');
        const room = baucuaRoom.getOrCreateRoom(TEST_THREAD);
        assert(room, 'Phòng Bầu Cua phải được khởi tạo');
        assert.strictEqual(room.threadID, TEST_THREAD);
        assert(['WAITING_BETS', 'ROLLING', 'SHOW_RESULT'].includes(room.phase));
        console.log('   ✅ getOrCreateRoom OK. Phase hiện tại:', room.phase);

        // Đảm bảo phòng ở phase WAITING_BETS
        room.phase = 'WAITING_BETS';
        room.timeLeft = 30;

        // Player 1 cược Bầu 20,000 xu và Cua 30,000 xu (Tổng 50,000 xu)
        const betRes1 = await request('POST', '/api/game/baucua/bet', {
            bets: {
                bau: 20000,
                cua: 30000
            }
        }, { 'Authorization': `Bearer ${token1}` });
        assert.strictEqual(betRes1.status, 200);
        assert.strictEqual(betRes1.body.success, true);
        assert.strictEqual(betRes1.body.totalPerMascot.bau, 20000);
        assert.strictEqual(betRes1.body.totalPerMascot.cua, 30000);
        assert.strictEqual(betRes1.body.newBalance, 250000);
        console.log('   ✅ Player 1 cược Bầu 20k, Cua 30k OK. Số dư mới:', betRes1.body.newBalance);

        // Player 2 cược Tôm 40,000 xu và Cá 10,000 xu (Tổng 50,000 xu)
        const betRes2 = await request('POST', '/api/game/baucua/bet', {
            bets: {
                tom: 40000,
                ca: 10000
            }
        }, { 'Authorization': `Bearer ${token2}` });
        assert.strictEqual(betRes2.status, 200);
        assert.strictEqual(betRes2.body.success, true);
        assert.strictEqual(betRes2.body.totalPerMascot.tom, 40000);
        assert.strictEqual(betRes2.body.totalPerMascot.ca, 10000);
        assert.strictEqual(betRes2.body.newBalance, 350000);
        console.log('   ✅ Player 2 cược Tôm 40k, Cá 10k OK. Số dư mới:', betRes2.body.newBalance);

        // 4. Test API Lịch Sử Bầu Cua
        console.log('\n🔹 4. Test API Lịch Sử (GET /api/game/baucua/history)...');
        const historyRes = await request('GET', '/api/game/baucua/history', null, {
            'Authorization': `Bearer ${token1}`
        });
        assert.strictEqual(historyRes.status, 200);
        assert.strictEqual(historyRes.body.success, true);
        assert(Array.isArray(historyRes.body.history));
        console.log('   ✅ Lịch sử Bầu Cua OK. Số lượng phiên:', historyRes.body.history.length);

        // 5. Test SSE Connection (GET /api/game/baucua/stream)
        console.log('\n🔹 5. Test SSE Stream Handshake & Init Event...');
        await new Promise((resolve, reject) => {
            const req = http.request({
                hostname: '127.0.0.1',
                port: TEST_PORT,
                path: '/api/game/baucua/stream',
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
                        console.log('   ✅ Đã nhận event init_room Bầu Cua qua SSE stream thành công!');
                        req.destroy(); // Đóng kết nối
                        resolve();
                    }
                });
            });
            req.on('error', (err) => {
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
        console.log('🎉 TẤT CẢ CÁC BÀI TEST BAUCUA ROOM & SSE PASS 100%!');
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
