const assert = require('assert');
const http = require('http');
const app = require('../app');
const db = require('../config/db');
const { signGameSessionToken } = require('../middleware/auth');

const TEST_PORT = 3195;
const TEST_UID = '555555555555551';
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
    console.log('🧪 BẮT ĐẦU KIỂM THỬ: REWARDS & WORK SYSTEM API');
    console.log('🧪 ====================================================\n');

    let server;
    try {
        // 1. Khởi động Test Server
        console.log(`🔹 1. Khởi chạy HTTP Server tại cổng ${TEST_PORT}...`);
        await new Promise((resolve) => {
            server = app.listen(TEST_PORT, () => {
                console.log(`   ✅ Test Server đã chạy tại: http://127.0.0.1:${TEST_PORT}`);
                resolve();
            });
        });

        // 2. Test Case 1: Chưa có tài khoản (no_account)
        console.log('\n🔹 2. Test Case 1: Chưa có tài khoản trong nhóm...');
        const ghostToken = signGameSessionToken('999999999999888', TEST_THREAD);
        const noAccRes = await request('POST', '/api/rewards/work', {}, {
            'Authorization': `Bearer ${ghostToken}`
        });
        assert.strictEqual(noAccRes.status, 200);
        assert.strictEqual(noAccRes.body.status, 'no_account');
        console.log('   ✅ Chặn user chưa có tài khoản OK:', noAccRes.body.message);

        // 3. Khởi tạo tài khoản test
        console.log('\n🔹 3. Khởi tạo tài khoản test và kiểm tra Status...');
        await db.run('DELETE FROM messenger_users WHERE psid = ?', [TEST_UID]);
        await db.run('DELETE FROM active_effects WHERE psid = ?', [TEST_UID]);
        await db.run(
            `INSERT INTO messenger_users (thread_id, psid, name, credits, level, energy, max_energy)
             VALUES (?, ?, 'Thợ Máy Cyber', 100000, 1, 10, 100)`,
            [TEST_THREAD, TEST_UID]
        );

        const token = signGameSessionToken(TEST_UID, TEST_THREAD);

        // Status check
        const statusRes = await request('GET', '/api/rewards/work/status', null, {
            'Authorization': `Bearer ${token}`
        });
        assert.strictEqual(statusRes.status, 200);
        assert.strictEqual(statusRes.body.success, true);
        assert.strictEqual(statusRes.body.energy, 10);
        console.log('   ✅ GET /api/rewards/work/status OK:', {
            energy: statusRes.body.energy,
            maxEnergy: statusRes.body.maxEnergy,
            hasVIP: statusRes.body.hasVIP,
            inCooldown: statusRes.body.inCooldown
        });

        // 4. Test Case 3: Thiếu thể lực (< 15)
        console.log('\n🔹 4. Test Case 3: Chặn khi thể lực < 15...');
        const outOfEnergyRes = await request('POST', '/api/rewards/work', {}, {
            'Authorization': `Bearer ${token}`
        });
        assert.strictEqual(outOfEnergyRes.status, 200);
        assert.strictEqual(outOfEnergyRes.body.status, 'out_of_energy');
        assert(outOfEnergyRes.body.currentEnergy < 15);
        console.log('   ✅ Chặn khi thể lực < 15 OK. Thể lực hiện tại:', outOfEnergyRes.body.currentEnergy);

        // 5. Cấp 100 thể lực & Test Case 6: Thành công hoặc Thất bại
        console.log('\n🔹 5. Cấp 100 thể lực & Test ca làm việc...');
        await db.run('UPDATE messenger_users SET energy = 100, last_energy_update_unix = strftime("%s", "now") WHERE psid = ?', [TEST_UID]);

        const workRes = await request('POST', '/api/rewards/work', {}, {
            'Authorization': `Bearer ${token}`
        });
        assert.strictEqual(workRes.status, 200);
        assert(['success', 'fail'].includes(workRes.body.status));
        console.log('   ✅ Ca làm việc thực hiện thành công. Kết quả:', {
            status: workRes.body.status,
            jobOrReason: workRes.body.jobName || workRes.body.reason,
            salaryOrLoss: workRes.body.salary || workRes.body.lostMoney,
            newBalance: workRes.body.newBalance,
            energyLeft: workRes.body.energy
        });

        // 6. Test Case 2: Cooldown (< 60s)
        console.log('\n🔹 6. Test Case 2: Chặn khi đang trong Cooldown 60s...');
        const cdRes = await request('POST', '/api/rewards/work', {}, {
            'Authorization': `Bearer ${token}`
        });
        assert.strictEqual(cdRes.status, 200);
        assert.strictEqual(cdRes.body.status, 'cooldown');
        assert(cdRes.body.timeLeft > 0 && cdRes.body.timeLeft <= 60);
        console.log('   ✅ Chặn Cooldown OK. Thời gian còn lại:', cdRes.body.timeLeft, 'giây');

        // 7. Test API Tổng Quan Phúc Lợi (GET /api/rewards/overview)
        console.log('\n🔹 7. Test API Tổng Quan Phúc Lợi (GET /api/rewards/overview)...');
        const overviewRes = await request('GET', '/api/rewards/overview', null, {
            'Authorization': `Bearer ${token}`
        });
        assert.strictEqual(overviewRes.status, 200);
        assert.strictEqual(overviewRes.body.success, true);
        assert.strictEqual(typeof overviewRes.body.canCheckin, 'boolean');
        assert.strictEqual(typeof overviewRes.body.inWorkCooldown, 'boolean');
        assert.strictEqual(typeof overviewRes.body.hasUnclaimedRewards, 'boolean');
        console.log('   ✅ GET /api/rewards/overview OK:', {
            canCheckin: overviewRes.body.canCheckin,
            inWorkCooldown: overviewRes.body.inWorkCooldown,
            workCooldownSeconds: overviewRes.body.workCooldownSeconds,
            currentEnergy: overviewRes.body.currentEnergy,
            hasUnclaimedRewards: overviewRes.body.hasUnclaimedRewards
        });

        // 8. Test API Điểm Danh Hàng Ngày (POST /api/rewards/checkin)
        console.log('\n🔹 8. Test API Điểm Danh Hàng Ngày (POST /api/rewards/checkin)...');
        const checkinRes = await request('POST', '/api/rewards/checkin', {}, {
            'Authorization': `Bearer ${token}`
        });
        assert.strictEqual(checkinRes.status, 200);
        assert.strictEqual(checkinRes.body.success, true);
        assert(checkinRes.body.reward >= 10000 && checkinRes.body.reward <= 100000);
        console.log('   ✅ Điểm danh lần 1 thành công:', {
            reward: checkinRes.body.reward,
            newBalance: checkinRes.body.newBalance
        });

        // Test điểm danh lần 2 trong ngày -> Phải bị từ chối
        const doubleCheckinRes = await request('POST', '/api/rewards/checkin', {}, {
            'Authorization': `Bearer ${token}`
        });
        assert.strictEqual(doubleCheckinRes.status, 200);
        assert.strictEqual(doubleCheckinRes.body.success, false);
        assert.strictEqual(doubleCheckinRes.body.status, 'already_checked_in');
        console.log('   ✅ Chặn điểm danh trùng lần 2 OK:', doubleCheckinRes.body.message);

        // 9. Dọn dẹp dữ liệu test
        console.log('\n🔹 9. Dọn dẹp dữ liệu test...');
        await db.run('DELETE FROM messenger_users WHERE psid = ?', [TEST_UID]);
        await db.run('DELETE FROM active_effects WHERE psid = ?', [TEST_UID]);
        console.log('   ✅ Đã xóa user test sạch sẽ.');

        console.log('\n🎉 ====================================================');
        console.log('🎉 TẤT CẢ CÁC BÀI TEST REWARDS & WORK SYSTEM ĐÃ PASS 100%!');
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
