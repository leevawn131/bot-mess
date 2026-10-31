const assert = require('assert');
const http = require('http');
const app = require('../app');
const db = require('../config/db');
const { signGameSessionToken, signTempToken } = require('../middleware/auth');
const economy = require('../services/economy');

const TEST_PORT = 3198;
const TEST_UID = '888888888888888';
const TEST_THREAD = '1523319575522034'; // Thread test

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
    console.log('🧪 BẮT ĐẦU KIỂM THỬ TỰ ĐỘNG: CORE GAME ENGINE & API');
    console.log('🧪 ====================================================\n');

    let server;
    try {
        // 1. Khởi tạo dữ liệu người chơi test trong SQLite
        console.log('🔹 1. Chuẩn bị dữ liệu tài khoản test trong SQLite...');
        await db.run('DELETE FROM messenger_users WHERE psid = ?', [TEST_UID]);
        await db.run(
            `INSERT INTO messenger_users (thread_id, psid, name, credits, level, energy, max_energy)
             VALUES (?, ?, 'Test Player', 500000, 1, 100, 100)`,
            [TEST_THREAD, TEST_UID]
        );
        console.log('   ✅ Đã tạo user test với số dư 500,000 xu.');

        // 2. Test Shared Economy Service
        console.log('\n🔹 2. Kiểm tra Economy Service...');
        const balance = await economy.getBalance(TEST_UID, TEST_THREAD);
        assert.strictEqual(balance, 500000, 'Số dư khởi tạo phải là 500k');
        console.log('   ✅ getBalance OK: 500,000 xu');

        const profile = await economy.getUserProfile(TEST_UID, TEST_THREAD);
        assert.strictEqual(profile.psid, TEST_UID);
        assert.strictEqual(profile.thread_id, TEST_THREAD);
        assert.strictEqual(profile.credits, 500000);
        console.log('   ✅ getUserProfile OK:', { name: profile.name, credits: profile.credits, energy: profile.energy });

        // 2.1 Test Settle Bet: Thắng (Win)
        console.log('\n🔹 3. Test economy.settleBet (Kịch bản Thắng)...');
        // Cược 50k, Thắng tỉ lệ 1:1 -> grossPayout = 100k, winProfit = 50k, thuế 5% = 2,500 -> netPayout = 97,500 -> delta = +47,500
        const winSettle = await economy.settleBet({
            psid: TEST_UID,
            thread_id: TEST_THREAD,
            betAmount: 50000,
            grossPayout: 100000,
            winProfit: 50000,
            gameName: 'test_game'
        });
        assert.strictEqual(winSettle.taxAmount, 2500, 'Thuế 5% của 50k phải là 2500');
        assert.strictEqual(winSettle.netPayout, 97500, 'Tiền thực nhận phải là 97500');
        assert.strictEqual(winSettle.delta, 47500, 'Delta phải là +47500');
        assert.strictEqual(winSettle.newBalance, 547500, 'Số dư mới phải là 547500');
        console.log('   ✅ Settle Win OK: Thuế 2,500 xu | Delta: +47,500 xu | Số dư mới:', winSettle.newBalance);

        // 2.2 Test Settle Bet: Thua (Lose)
        console.log('\n🔹 4. Test economy.settleBet (Kịch bản Thua)...');
        // Cược 47,500, Thua -> grossPayout = 0, winProfit = 0 -> netPayout = 0 -> delta = -47,500
        const loseSettle = await economy.settleBet({
            psid: TEST_UID,
            thread_id: TEST_THREAD,
            betAmount: 47500,
            grossPayout: 0,
            winProfit: 0,
            gameName: 'test_game'
        });
        assert.strictEqual(loseSettle.delta, -47500);
        assert.strictEqual(loseSettle.newBalance, 500000);
        console.log('   ✅ Settle Lose OK: Delta: -47,500 xu | Số dư mới:', loseSettle.newBalance);

        // 2.3 Test Insufficient Balance
        console.log('\n🔹 5. Test Không đủ số dư...');
        try {
            await economy.settleBet({
                psid: TEST_UID,
                thread_id: TEST_THREAD,
                betAmount: 999999999,
                grossPayout: 0,
                winProfit: 0
            });
            assert.fail('Phải ném lỗi INSUFFICIENT_BALANCE');
        } catch (err) {
            assert.strictEqual(err.code, 'INSUFFICIENT_BALANCE');
            console.log('   ✅ Chặn cược vượt quá số dư thành công:', err.message);
        }

        // 3. Khởi chạy HTTP Server test
        console.log(`\n🔹 6. Khởi động HTTP Test Server tại cổng ${TEST_PORT}...`);
        await new Promise((resolve) => {
            server = app.listen(TEST_PORT, () => {
                console.log(`   ✅ Test Server đã chạy tại: http://127.0.0.1:${TEST_PORT}`);
                resolve();
            });
        });

        // 4. Test API Xác thực Token
        console.log('\n🔹 7. Test Xác thực Game Session JWT Middleware...');
        const gameToken = signGameSessionToken(TEST_UID, TEST_THREAD);
        const tempToken = signTempToken(TEST_UID);

        // Gọi không có token -> 401
        const noTokenRes = await request('GET', '/api/game/profile');
        assert.strictEqual(noTokenRes.status, 401);
        console.log('   ✅ Không có token -> 401 Unauthorized OK');

        // Gọi bằng Temp Token (chưa chọn server) -> 403
        const tempTokenRes = await request('GET', '/api/game/profile', null, {
            'Authorization': `Bearer ${tempToken}`
        });
        assert.strictEqual(tempTokenRes.status, 403);
        console.log('   ✅ Dùng Temp Token vào API Game -> 403 Forbidden OK');

        // Gọi bằng Game Token -> 200
        const profileRes = await request('GET', '/api/game/profile', null, {
            'Authorization': `Bearer ${gameToken}`
        });
        assert.strictEqual(profileRes.status, 200);
        assert.strictEqual(profileRes.body.success, true);
        assert.strictEqual(profileRes.body.profile.psid, TEST_UID);
        console.log('   ✅ GET /api/game/profile OK:', profileRes.body.profile);

        // 5. Test API Tài Xỉu (POST /api/game/taixiu/bet)
        console.log('\n🔹 8. Test API Đặt Cược Tài Xỉu (POST /api/game/taixiu/bet)...');
        
        // 5.1 Cược sai lựa chọn
        const invalidChoiceRes = await request('POST', '/api/game/taixiu/bet', {
            choice: 'invalid_choice',
            amount: 10000
        }, { 'Authorization': `Bearer ${gameToken}` });
        assert.strictEqual(invalidChoiceRes.status, 400);
        console.log('   ✅ Lựa chọn cược sai -> 400 Bad Request OK');

        // 5.2 Cược số tiền < 1000
        const invalidAmountRes = await request('POST', '/api/game/taixiu/bet', {
            choice: 'tai',
            amount: 500
        }, { 'Authorization': `Bearer ${gameToken}` });
        assert.strictEqual(invalidAmountRes.status, 400);
        console.log('   ✅ Tiền cược < 1000 -> 400 Bad Request OK');

        // 5.3 Cược hợp lệ 10,000 xu vào phòng Tài Xỉu
        const txRes = await request('POST', '/api/game/taixiu/bet', {
            choice: 'tai',
            amount: 10000
        }, { 'Authorization': `Bearer ${gameToken}` });
        assert.strictEqual(txRes.status, 200);
        assert.strictEqual(txRes.body.success, true);
        assert(txRes.body.bet && txRes.body.bet.choice === 'tai');
        assert.strictEqual(txRes.body.newBalance, 490000);
        console.log('   ✅ POST /api/game/taixiu/bet (Room Mode) OK:', {
            choice: txRes.body.bet.choice,
            amount: txRes.body.bet.amount,
            totalTai: txRes.body.totalTai,
            totalXiu: txRes.body.totalXiu,
            new_balance: txRes.body.newBalance
        });

        // 5.4 Test Soi Cầu History (GET /api/game/taixiu/history)
        console.log('\n🔹 9. Test API Lịch Sử Soi Cầu (GET /api/game/taixiu/history)...');
        const historyRes = await request('GET', '/api/game/taixiu/history', null, {
            'Authorization': `Bearer ${gameToken}`
        });
        assert.strictEqual(historyRes.status, 200);
        assert.strictEqual(historyRes.body.success, true);
        assert(Array.isArray(historyRes.body.history));
        console.log('   ✅ GET /api/game/taixiu/history OK:', historyRes.body.history.slice(-3));

        // 6. Test API Bầu Cua (POST /api/game/baucua/bet)
        console.log('\n🔹 10. Test API Đặt Cược Bầu Cua (POST /api/game/baucua/bet)...');
        
        // 6.1 Cược nhiều linh vật (Bầu 10k, Cua 20k, Tôm 10k)
        const bcRes = await request('POST', '/api/game/baucua/bet', {
            bets: {
                bau: 10000,
                cua: 20000,
                tom: 10000
            }
        }, { 'Authorization': `Bearer ${gameToken}` });
        assert.strictEqual(bcRes.status, 200);
        assert.strictEqual(bcRes.body.bet.totalBet, 40000);
        assert.strictEqual(bcRes.body.newBalance, 450000);
        console.log('   ✅ POST /api/game/baucua/bet (Room Mode) OK:', {
            total_bet: bcRes.body.bet.totalBet,
            totalPerMascot: bcRes.body.totalPerMascot,
            new_balance: bcRes.body.newBalance
        });

        // 7. Test Concurrency & Anti-Race Condition
        console.log('\n🔹 11. Test Chống Race Condition (10 Cược Đồng Thời)...');
        const balanceBefore = await economy.getBalance(TEST_UID, TEST_THREAD);
        const concurrentPromises = [];
        for (let i = 0; i < 10; i++) {
            concurrentPromises.push(
                request('POST', '/api/game/taixiu/bet', {
                    choice: i % 2 === 0 ? 'tai' : 'xiu',
                    amount: 5000
                }, { 'Authorization': `Bearer ${gameToken}` })
            );
        }

        const results = await Promise.all(concurrentPromises);
        const allSuccessful = results.every(r => r.status === 200 && r.body.success === true);
        assert(allSuccessful, 'Tất cả 10 cược đồng thời phải thành công mà không bị deadlock hay race condition');
        
        const balanceAfter = await economy.getBalance(TEST_UID, TEST_THREAD);
        console.log(`   ✅ 10 Cược đồng thời hoàn tất 100%! Số dư trước: ${balanceBefore.toLocaleString('vi-VN')} -> Sau: ${balanceAfter.toLocaleString('vi-VN')}`);

        // 8. Dọn dẹp dữ liệu test
        console.log('\n🔹 12. Dọn dẹp dữ liệu test...');
        await db.run('DELETE FROM messenger_users WHERE psid = ?', [TEST_UID]);
        console.log('   ✅ Đã xóa user test sạch sẽ.');

        console.log('\n🎉 ====================================================');
        console.log('🎉 TẤT CẢ 12/12 BÀI TEST CORE GAME ENGINE & API ĐÃ VƯỢT QUA 100%!');
        console.log('🎉 ====================================================\n');

    } catch (err) {
        console.error('❌ BÀI TEST THẤT BẠI:', err);
        process.exit(1);
    } finally {
        if (server) {
            server.close();
        }
        await db.close();
        process.exit(0);
    }
}

runTests();
