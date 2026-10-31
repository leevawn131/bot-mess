const assert = require('assert');
const http = require('http');
const app = require('../app');
const db = require('../config/db');
const paths = require('../config/paths');
const dangkyCmd = require('../../../modules/commands/dangky');
const { verifyGameSession } = require('../middleware/auth');

const TEST_PORT = 3199;
let testServer = null;

function request(method, path, body = null, headers = {}) {
    return new Promise((resolve, reject) => {
        const postData = body ? JSON.stringify(body) : null;
        const options = {
            hostname: '127.0.0.1',
            port: TEST_PORT,
            path: path,
            method: method,
            headers: {
                'Content-Type': 'application/json',
                ...(postData ? { 'Content-Length': Buffer.byteLength(postData) } : {}),
                ...headers
            }
        };

        const req = http.request(options, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                try {
                    const parsed = JSON.parse(data);
                    resolve({ status: res.statusCode, headers: res.headers, body: parsed });
                } catch (e) {
                    resolve({ status: res.statusCode, headers: res.headers, body: data });
                }
            });
        });

        req.on('error', reject);
        if (postData) req.write(postData);
        req.end();
    });
}

async function runTests() {
    console.log('🧪 ====================================================');
    console.log('🧪 BẮT ĐẦU KIỂM THỬ TỰ ĐỘNG: AUTH & SERVER SELECTION');
    console.log('🧪 ====================================================\n');

    // 1. Kiểm tra cấu hình Paths
    console.log('🔹 1. Kiểm tra Absolute Paths Config...');
    assert(paths.BOT_ROOT.endsWith('bot-mess'), 'BOT_ROOT phải trỏ tới bot-mess');
    assert(paths.DB_PATH.includes('bot.db'), 'DB_PATH phải trỏ tới bot.db');
    console.log('   ✅ BOT_ROOT:', paths.BOT_ROOT);
    console.log('   ✅ DB_PATH:', paths.DB_PATH);

    // 2. Kiểm tra Kết nối SQLite WAL
    console.log('\n🔹 2. Kiểm tra SQLite Database Connection & WAL Mode...');
    const health = await db.healthCheck();
    assert(health.healthy === true, 'Database phải ở trạng thái healthy');
    console.log('   ✅ SQLite Health:', health);

    // 3. Khởi động Test HTTP Server
    await new Promise((resolve) => {
        testServer = app.listen(TEST_PORT, '127.0.0.1', resolve);
    });
    console.log(`\n🔹 3. Test HTTP Server khởi chạy tại cổng ${TEST_PORT}`);

    // 4. Kiểm tra Health Check Endpoint
    console.log('\n🔹 4. Test GET /api/health...');
    const healthRes = await request('GET', '/api/health');
    assert.strictEqual(healthRes.status, 200);
    assert.strictEqual(healthRes.body.status, 'online');
    assert.strictEqual(healthRes.body.database.healthy, true);
    console.log('   ✅ GET /api/health OK:', healthRes.body.status);

    // 5. Test Lệnh Bot !dangky (modules/commands/dangky.js)
    console.log('\n🔹 5. Test Bot Command !dangky (Rào chắn 1-1 & Mã hóa)...');
    
    const testUID = '999999999999999';
    const testPassword = 'TestPassword123@';
    let mockSentMessages = [];
    const mockApi = {
        sendMessage: (msg, tid, mid) => {
            mockSentMessages.push({ msg, tid, mid });
            return Promise.resolve({ messageID: 'mock_mid' });
        }
    };

    // 5.1. Test Rào chắn nhóm chat: threadID !== senderID
    mockSentMessages = [];
    await dangkyCmd.execute({
        api: mockApi,
        event: {
            threadID: '1234567890_GROUP',
            senderID: testUID,
            messageID: 'msg_1'
        },
        args: [testPassword],
        config: { prefix: '!' }
    });
    assert(mockSentMessages.length > 0, 'Phải có tin nhắn phản hồi');
    assert(mockSentMessages[0].msg.includes('CẢNH BÁO BẢO MẬT'), 'Phải chặn khi gõ trong nhóm');
    console.log('   ✅ Rào chắn bảo mật nhóm chat: ĐÃ CHẶN THÀNH CÔNG');

    // 5.2. Test Mật khẩu quá ngắn (< 6 ký tự)
    mockSentMessages = [];
    await dangkyCmd.execute({
        api: mockApi,
        event: {
            threadID: testUID, // Chat 1-1
            senderID: testUID,
            messageID: 'msg_2'
        },
        args: ['123'],
        config: { prefix: '!' }
    });
    assert(mockSentMessages[0].msg.includes('Mật khẩu quá ngắn'), 'Phải từ chối mật khẩu < 6 ký tự');
    console.log('   ✅ Kiểm tra độ dài mật khẩu (< 6 ký tự): ĐÃ TỪ CHỐI THÀNH CÔNG');

    // 5.3. Test Đăng ký thành công chat 1-1
    mockSentMessages = [];
    await dangkyCmd.execute({
        api: mockApi,
        event: {
            threadID: testUID, // Chat 1-1
            senderID: testUID,
            messageID: 'msg_3'
        },
        args: [testPassword],
        config: { prefix: '!' }
    });
    assert(mockSentMessages[0].msg.includes('ĐĂNG KÝ / ĐỔI MẬT KHẨU THÀNH CÔNG'), 'Phải đăng ký thành công');
    console.log('   ✅ Đăng ký chat 1-1 với Bot: THÀNH CÔNG');

    // Kiểm tra trực tiếp trong SQLite table web_accounts
    const dbAcc = await db.get('SELECT * FROM web_accounts WHERE psid = ?', [testUID]);
    assert(dbAcc, 'Tài khoản phải tồn tại trong web_accounts');
    assert(dbAcc.password_hash.startsWith('$2'), 'Mật khẩu phải được hash bằng bcrypt');
    console.log('   ✅ SQLite web_accounts verification: PSID đã lưu với bcrypt hash!');

    // 6. Test API /api/auth/login
    console.log('\n🔹 6. Test POST /api/auth/login...');

    // 6.1. Đăng nhập với tài khoản chưa đăng ký
    const nonExistRes = await request('POST', '/api/auth/login', {
        uid: '000000000000000',
        password: 'any_password'
    });
    assert.strictEqual(nonExistRes.status, 401);
    assert.strictEqual(nonExistRes.body.success, false);
    console.log('   ✅ Đăng nhập UID không tồn tại -> 401 OK');

    // 6.2. Đăng nhập sai mật khẩu
    const wrongPassRes = await request('POST', '/api/auth/login', {
        uid: testUID,
        password: 'WrongPassword123'
    });
    assert.strictEqual(wrongPassRes.status, 401);
    assert.strictEqual(wrongPassRes.body.success, false);
    console.log('   ✅ Đăng nhập sai mật khẩu -> 401 OK');

    // 6.3. Đăng nhập đúng mật khẩu
    const loginRes = await request('POST', '/api/auth/login', {
        uid: testUID,
        password: testPassword
    });
    assert.strictEqual(loginRes.status, 200);
    assert.strictEqual(loginRes.body.success, true);
    assert(loginRes.body.token, 'Phải trả về session token');
    const tempToken = loginRes.body.token;
    console.log('   ✅ Đăng nhập thành công -> Cấp Temp Token:', tempToken.slice(0, 30) + '...');

    // 7. Test API /api/auth/servers (Lấy danh sách Server)
    console.log('\n🔹 7. Test GET /api/auth/servers...');
    const serversRes = await request('GET', '/api/auth/servers', null, {
        'Authorization': `Bearer ${tempToken}`
    });
    assert.strictEqual(serversRes.status, 200);
    assert.strictEqual(serversRes.body.success, true);
    assert(Array.isArray(serversRes.body.servers), 'Phải trả về mảng servers');
    assert(serversRes.body.servers.length > 0, 'Phải có ít nhất 1 server (global)');
    console.log('   ✅ Danh sách Server trả về:', serversRes.body.servers.map(s => ({ id: s.thread_id, name: s.server_name, credits: s.credits })));

    // 8. Test API /api/auth/select-server (Chọn Server & Cấp Game Session Token)
    console.log('\n🔹 8. Test POST /api/auth/select-server...');
    const selectedThread = serversRes.body.servers[0].thread_id;
    const selectRes = await request('POST', '/api/auth/select-server', {
        thread_id: selectedThread
    }, {
        'Authorization': `Bearer ${tempToken}`
    });
    assert.strictEqual(selectRes.status, 200);
    assert.strictEqual(selectRes.body.success, true);
    assert(selectRes.body.token, 'Phải trả về Game Session Token');
    assert.strictEqual(selectRes.body.session.thread_id, selectedThread);
    const gameToken = selectRes.body.token;
    console.log('   ✅ Chọn Server thành công -> Cấp Game Session Token:', gameToken.slice(0, 30) + '...');
    console.log('   ✅ Thông tin Game Session:', selectRes.body.session);

    // 9. Test API /api/auth/me (Kiểm tra Game Session Token)
    console.log('\n🔹 9. Test GET /api/auth/me với Game Session Token...');
    const meRes = await request('GET', '/api/auth/me', null, {
        'Authorization': `Bearer ${gameToken}`
    });
    assert.strictEqual(meRes.status, 200);
    assert.strictEqual(meRes.body.authenticated, true);
    assert.strictEqual(meRes.body.type, 'game_session');
    assert.strictEqual(meRes.body.user.psid, testUID);
    assert.strictEqual(meRes.body.user.thread_id, selectedThread);
    console.log('   ✅ GET /api/auth/me Game Session OK:', meRes.body.user);

    // 10. Dọn dẹp dữ liệu test trong database
    console.log('\n🔹 10. Dọn dẹp dữ liệu test...');
    await db.run('DELETE FROM web_accounts WHERE psid = ?', [testUID]);
    await db.run('DELETE FROM messenger_users WHERE psid = ?', [testUID]);
    console.log('   ✅ Đã xóa tài khoản test khỏi database sạch sẽ.');

    // 11. Đóng server & kết nối
    testServer.close();
    await db.close();

    console.log('\n🎉 ====================================================');
    console.log('🎉 TẤT CẢ 10/10 BÀI TEST TỰ ĐỘNG ĐÃ VƯỢT QUA 100%!');
    console.log('🎉 ====================================================\n');
}

runTests().catch((err) => {
    console.error('❌ TEST FAILED:', err);
    if (testServer) testServer.close();
    db.close();
    process.exit(1);
});
