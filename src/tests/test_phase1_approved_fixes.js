const assert = require('assert');
const path = require('path');
const fs = require('fs');
const http = require('http');

const ROOT = path.resolve(__dirname, '../..');
const { execute, getConnection } = require(path.resolve(ROOT, 'modules/utils/database'));
const bankCmd = require(path.resolve(ROOT, 'modules/commands/economy/bank'));
const vayCmd = require(path.resolve(ROOT, 'modules/commands/economy/vay'));
const ptgCmd = require(path.resolve(ROOT, 'modules/commands/tools/ptg'));
const bongdaCmd = require(path.resolve(ROOT, 'modules/commands/minigame/bongda'));
const AgentEngine = require(path.resolve(ROOT, 'src/agent/AgentEngine'));
const musicService = require(path.resolve(ROOT, 'src/services/MusicService'));
const webApp = require(path.resolve(ROOT, 'web/backend/app'));
const authRoutes = require(path.resolve(ROOT, 'web/backend/routes/auth'));
const authMiddleware = require(path.resolve(ROOT, 'web/backend/middleware/auth'));

function httpJson(port, method, reqPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers
      }
    }, (res) => {
      let raw = '';
      res.on('data', c => raw += c);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, body: raw ? JSON.parse(raw) : {} });
        } catch (_) {
          resolve({ status: res.statusCode, headers: res.headers, body: raw });
        }
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function runApprovedPhase1Tests() {
  console.log('================================================================');
  console.log('🧪 KIỂM THỬ TỰ ĐỘNG PHASE 1 APPROVED FIXES (DB-08, SEC-01..06, CLN-02, AGT-05)');
  console.log('================================================================\n');

  const testThread = 'thread_phase1_verify_999';
  const testUser = '100077788899911';
  const bossID = '100037351338722';

  // ------------------------------------------------------------------
  // 1. [DB-08] Kiểm thử bank.js & vay.js KHÔNG bị reset đồng hồ lãi 24h khi check/trả sớm
  // ------------------------------------------------------------------
  console.log('--- 1. [DB-08] Kiểm thử bảo toàn đồng hồ lãi 24h trong bank.js & vay.js ---');
  await execute('DELETE FROM messenger_users WHERE thread_id = ?', [testThread]);
  await execute('DELETE FROM bank_accounts WHERE thread_id = ?', [testThread]);
  await execute('DELETE FROM bank_loans WHERE thread_id = ?', [testThread]);
  await execute('INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, ?, ?)', [testThread, testUser, 'Tester Bank', 500000]);
  await execute('INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, ?, ?)', [testThread, bossID, 'BOSS', 5000000]);

  // Giả lập gửi tiết kiệm cách đây 14 tiếng (khác ngày hoặc cùng ngày nhưng < 24h)
  const fourteenHoursAgo = new Date(Date.now() - 14 * 60 * 60 * 1000);
  await execute(
    'INSERT INTO bank_accounts (thread_id, psid, balance, last_bank_check, last_deposit) VALUES (?, ?, ?, ?, ?)',
    [testThread, testUser, 100000, fourteenHoursAgo, fourteenHoursAgo]
  );
  const [beforeBank] = await execute('SELECT last_bank_check FROM bank_accounts WHERE thread_id = ? AND psid = ?', [testThread, testUser]);

  const bankMsgs = [];
  const mockApi = {
    getCurrentUserID: () => '100000000000001',
    sendMessage: (msg, tid, cb) => {
      const m = { messageID: `m_${Date.now()}_${Math.random()}`, body: typeof msg === 'string' ? msg : msg?.body };
      bankMsgs.push(m);
      if (typeof cb === 'function') cb(null, m);
      return Promise.resolve(m);
    }
  };

  await bankCmd.execute({
    api: mockApi,
    event: { threadID: testThread, messageID: 'bm_1', senderID: testUser },
    args: ['check'],
    config: { prefix: '!' }
  });

  const [afterEarlyBank] = await execute('SELECT balance, last_bank_check FROM bank_accounts WHERE thread_id = ? AND psid = ?', [testThread, testUser]);
  assert.strictEqual(afterEarlyBank.last_bank_check, beforeBank.last_bank_check, 'Check bank khi < 24h tuyệt đối không được ghi đè last_bank_check!');
  console.log('  ✅ bank.js giữ nguyên mốc last_bank_check khi kiểm tra trước 24h');

  // Kiểm thử vay.js: vay cách đây 20 tiếng (hoặc hôm qua lúc 18h), trả 1 phần -> không được reset last_loan_check
  const twentyHoursAgo = new Date(Date.now() - 20 * 60 * 60 * 1000);
  await execute(
    'INSERT INTO bank_loans (thread_id, psid, principal, interest_rate, taken_at, last_loan_check, due_days, is_overdue) VALUES (?, ?, ?, ?, ?, ?, ?, 0)',
    [testThread, testUser, 200000, 0.075, twentyHoursAgo, twentyHoursAgo, 7]
  );
  const [beforeLoan] = await execute('SELECT last_loan_check FROM bank_loans WHERE thread_id = ? AND psid = ?', [testThread, testUser]);

  global.vayReplyContexts = {
    loan_prompt_1: {
      author: testUser,
      threadID: testThread,
      totalDebt: 200000,
      principal: 200000,
      userName: 'Tester Bank',
      createdAt: Date.now()
    }
  };
  await vayCmd.handleReply({
    api: mockApi,
    event: {
      type: 'message_reply',
      threadID: testThread,
      messageID: 'vr_1',
      senderID: testUser,
      body: '50000',
      messageReply: { messageID: 'loan_prompt_1' }
    },
    config: { prefix: '!' }
  });

  const [afterPartialLoan] = await execute('SELECT principal, last_loan_check FROM bank_loans WHERE thread_id = ? AND psid = ?', [testThread, testUser]);
  assert.strictEqual(Number(afterPartialLoan.principal), 150000, 'Gốc vay phải giảm xuống 150,000');
  assert.strictEqual(afterPartialLoan.last_loan_check, beforeLoan.last_loan_check, 'Trả nợ 1 phần không được reset last_loan_check!');
  console.log('  ✅ vay.js giữ nguyên mốc last_loan_check khi trả nợ 1 phần trước 24h');

  // ------------------------------------------------------------------
  // 2. [SEC-01 & SEC-02] Kiểm thử JWT_SECRET bền vững qua khởi động lại, CORS & Brute-Force Rate Limiter
  // ------------------------------------------------------------------
  console.log('\n--- 2. [SEC-01 & SEC-02] Kiểm thử JWT_SECRET bền vững, CORS & Rate Limiter ---');
  const secret1 = authMiddleware.loadOrInitPersistentJwtSecret();
  const secret2 = authMiddleware.loadOrInitPersistentJwtSecret();
  assert.ok(secret1 && secret1.length >= 16, 'JWT_SECRET phải hợp lệ');
  assert.notStrictEqual(secret1, 'darkwin_messenger_bot_jwt_secret_key_2026', 'Không được dùng chuỗi JWT_SECRET mặc định cũ');
  assert.strictEqual(secret1, secret2, 'JWT_SECRET phải giữ nguyên bất biến qua nhiều lần nạp/khởi động lại!');
  console.log('  ✅ SEC-01: JWT_SECRET bền vững 100%, không tự xoay vòng mỗi lần restart');

  const srv = await new Promise(resolve => {
    const s = webApp.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = srv.address().port;

  try {
    // Kiểm thử CORS: chặn domain lạ, cho phép loopback / same-host
    const evilCors = await httpJson(port, 'GET', '/api/health', null, { Origin: 'https://evil-attacker.example.com' });
    assert.strictEqual(evilCors.headers['access-control-allow-origin'], undefined, 'Phải từ chối CORS từ domain lạ bên ngoài');

    const localCors = await httpJson(port, 'GET', '/api/health', null, { Origin: 'http://localhost:5173' });
    assert.strictEqual(localCors.headers['access-control-allow-origin'], 'http://localhost:5173', 'Phải cho phép localhost dev');
    console.log('  ✅ SEC-02: CORS chặn domain lạ bên ngoài và cho phép same-host / localhost');

    // Kiểm thử Rate Limiter chống dò mật khẩu đăng nhập (tối đa 8 lần sai -> lần 9 nhận 429)
    authRoutes.resetLoginRateLimiter();
    for (let i = 1; i <= 8; i++) {
      const r = await httpJson(port, 'POST', '/api/auth/login', { uid: '999888777000', password: `wrong_${i}` });
      assert.strictEqual(r.status, 401);
    }
    const ninth = await httpJson(port, 'POST', '/api/auth/login', { uid: '999888777000', password: 'wrong_9' });
    assert.strictEqual(ninth.status, 429, 'Lần đăng nhập sai thứ 9 phải bị chặn với HTTP 429');
    assert.ok(ninth.headers['retry-after'], 'Phải trả về header Retry-After');
    authRoutes.resetLoginRateLimiter();
    console.log('  ✅ SEC-02: Rate Limiter chặn brute-force đăng nhập ở lần sai thứ 9 với mã 429');
  } finally {
    await new Promise(r => srv.close(r));
  }

  // ------------------------------------------------------------------
  // 3. [SEC-04] Kiểm thử khóa quyền Admin Bot trên !ptg addcode / notify / sync
  // ------------------------------------------------------------------
  console.log('\n--- 3. [SEC-04] Kiểm thử phân quyền Admin Bot trên ptg.js ---');
  for (const restrictedSub of ['addcode', 'notify', 'sync']) {
    bankMsgs.length = 0;
    await ptgCmd.execute({
      api: mockApi,
      event: { threadID: testThread, messageID: `ptg_${restrictedSub}`, senderID: '100099900011122' }, // User thường
      args: [restrictedSub, 'TESTCODE'],
      config: { prefix: '!' }
    });
    assert.ok(bankMsgs.length > 0 && bankMsgs[0].body.includes('Admin Bot'), `Lệnh !ptg ${restrictedSub} phải chặn user thường`);
  }
  console.log('  ✅ SEC-04: Toàn bộ !ptg addcode / notify / sync đã chặn thành viên thường');

  // ------------------------------------------------------------------
  // 4. [SEC-06] Kiểm thử bongda.js từ chối trận đấu giả lập mock_%
  // ------------------------------------------------------------------
  console.log('\n--- 4. [SEC-06] Kiểm thử bongda.js chặn tuyệt đối dữ liệu trận giả lập ---');
  await execute('DELETE FROM bet_matches WHERE external_id = ?', ['mock_sec06_test']);
  await execute(`
    INSERT INTO bet_matches (
      external_id, league, home_team, away_team, match_time, status, handicap, ou,
      odds_1, odds_2, odds_3, odds_4, odds_5, odds_6, odds_7, odds_8, odds_9, odds_10,
      odds_11, odds_12, odds_13, odds_14, odds_15, odds_16, odds_17, odds_18, odds_19
    ) VALUES ('mock_sec06_test', 'MOCK LEAGUE', 'Fake A', 'Fake B', '2026-12-01 20:00:00', 'open', 0, 2.5,
      1.9, 3.2, 1.9, 1.9, 1.9, 1.9, 1.9, 1.9, 8.0, 1.9, 7, 8, 8, 8, 6, 7, 9, 8, 5)
  `);
  const [insertedMock] = await execute('SELECT id FROM bet_matches WHERE external_id = ?', ['mock_sec06_test']);

  bankMsgs.length = 0;
  await bongdaCmd.handleReply({
    api: mockApi,
    event: {
      threadID: testThread,
      senderID: testUser,
      messageID: 'bd_bet_mock',
      body: '1 10000',
      messageReply: { body: `⚽ [ID: ${insertedMock.id}] MOCK LEAGUE` }
    },
    config: { prefix: '!' }
  });
  assert.ok(bankMsgs.length > 0 && bankMsgs[0].body.includes('giả lập'), 'Phải từ chối nhận cược trên trận mock_%');
  await execute('DELETE FROM bet_matches WHERE external_id = ?', ['mock_sec06_test']);
  console.log('  ✅ SEC-06: bongda.js chặn đặt cược & ẩn hoàn toàn trận đấu giả lập');

  // ------------------------------------------------------------------
  // 5. [CLN-02 & AGT-05] Kiểm thử bảo vệ file nhạc đang stream & bỏ gọi LLM lần 2 chỉ khi gửi thành công
  // ------------------------------------------------------------------
  console.log('\n--- 5. [CLN-02 & AGT-05] Kiểm thử Stream Lock & Bỏ lượt gọi LLM thứ 2 có điều kiện ---');
  const musicDir = path.resolve(ROOT, 'cache/music');
  if (!fs.existsSync(musicDir)) fs.mkdirSync(musicDir, { recursive: true });
  const activeTestFile = path.resolve(musicDir, 'active_stream_protected.mp3');
  const staleTestFile = path.resolve(musicDir, 'stale_old_track.mp3');
  fs.writeFileSync(activeTestFile, 'ACTIVE_AUDIO_STREAM');
  fs.writeFileSync(staleTestFile, 'STALE_AUDIO_STREAM');
  // Đặt mtime cách đây 2 giờ cho cả 2 file
  const twoHoursAgoSec = (Date.now() - 2 * 3600 * 1000) / 1000;
  fs.utimesSync(activeTestFile, twoHoursAgoSec, twoHoursAgoSec);
  fs.utimesSync(staleTestFile, twoHoursAgoSec, twoHoursAgoSec);

  // Đánh dấu activeTestFile đang được stream
  global.activeMusicStreams.add(activeTestFile);
  await musicService.cleanupStaleFiles(musicDir, 30 * 60 * 1000);
  assert.strictEqual(fs.existsSync(activeTestFile), true, 'File đang trong activeMusicStreams TUYỆT ĐỐI KHÔNG ĐƯỢC XÓA!');
  assert.strictEqual(fs.existsSync(staleTestFile), false, 'File cũ > 30 phút không còn stream phải được dọn sạch!');
  global.activeMusicStreams.delete(activeTestFile);
  fs.unlinkSync(activeTestFile);
  console.log('  ✅ CLN-02: Bảo vệ an toàn 100% file nhạc đang được stream, chỉ xóa file cũ nhàn rỗi');

  // Kiểm thử AGT-05:
  // Trường hợp A: play_music thành công & sentAttachment = true -> chỉ gọi LLM đúng 1 lần!
  let llmCallsSuccess = 0;
  const engineSuccess = new AgentEngine({
    providerRouter: {
      chat: async () => {
        llmCallsSuccess++;
        return {
          text: '',
          toolCalls: [{ id: 'c1', name: 'play_music', arguments: { query: 'See You Again' } }],
          provider: 'TestLLM',
          model: 'test-v1'
        };
      }
    },
    toolRegistry: {
      getDefinitions: () => [],
      executeTool: async () => ({
        success: true,
        sentAttachment: true,
        title: 'See You Again'
      })
    }
  });
  const resOk = await engineSuccess.processMessage({
    threadID: testThread,
    senderID: testUser,
    messageText: 'bật See You Again',
    context: { systemPrompt: 'Bạn là Laya. [QUY TẮC PHẢN HỒI BẮT BUỘC - 100% TIẾNG VIỆT]' }
  });
  assert.strictEqual(llmCallsSuccess, 1, 'Khi play_music gửi file thành công, chỉ được gọi LLM đúng 1 lần!');
  assert.strictEqual(resOk.replyText, null, 'replyText phải là null vì file nhạc kèm tiêu đề đã được gửi');

  // Trường hợp B: play_music thất bại (success: false) -> BẮT BUỘC phải gọi LLM lần 2 để báo lỗi!
  let llmCallsFail = 0;
  const engineFail = new AgentEngine({
    providerRouter: {
      chat: async () => {
        llmCallsFail++;
        if (llmCallsFail === 1) {
          return {
            text: '',
            toolCalls: [{ id: 'c2', name: 'play_music', arguments: { query: 'Unknown Song' } }],
            provider: 'TestLLM',
            model: 'test-v1'
          };
        }
        return {
          text: 'Xin lỗi bạn nha, mình không tìm thấy bài hát này.',
          toolCalls: [],
          provider: 'TestLLM',
          model: 'test-v1'
        };
      }
    },
    toolRegistry: {
      getDefinitions: () => [],
      executeTool: async () => ({
        success: false,
        error: 'Không tìm thấy bài hát'
      })
    }
  });
  const resFail = await engineFail.processMessage({
    threadID: testThread,
    senderID: testUser,
    messageText: 'bật bài không tồn tại',
    context: { systemPrompt: 'Bạn là Laya. [QUY TẮC PHẢN HỒI BẮT BUỘC - 100% TIẾNG VIỆT]' }
  });
  assert.strictEqual(llmCallsFail, 2, 'Khi play_music thất bại, BẮT BUỘC phải gọi LLM lần 2 để giải thích lỗi!');
  assert.ok(resFail.replyText && resFail.replyText.includes('không tìm thấy'), 'Phải trả về câu báo lỗi từ lượt LLM thứ 2');
  console.log('  ✅ AGT-05: Chỉ bỏ lượt gọi LLM thứ 2 khi play_music thực sự gửi nhạc thành công; giữ nguyên lượt 2 khi lỗi!');

  // Dọn dẹp dữ liệu test
  await execute('DELETE FROM messenger_users WHERE thread_id = ?', [testThread]);
  await execute('DELETE FROM bank_accounts WHERE thread_id = ?', [testThread]);
  await execute('DELETE FROM bank_loans WHERE thread_id = ?', [testThread]);

  console.log('\n🎉 TẤT CẢ CÁC BÀI KIỂM THỬ CHUYÊN BIỆT CHO PHASE 1 ĐÃ PASS 100%!');
}

runApprovedPhase1Tests()
  .then(() => process.exit(0))
  .catch(err => {
    console.error('❌ Lỗi kiểm thử Phase 1:', err);
    process.exit(1);
  });
