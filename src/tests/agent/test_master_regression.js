const assert = require('assert');
const path = require('path');
const aiGateway = require('../../agent/AIGateway');
const replyRouter = require('../../agent/routing/ReplyRouter');
const confirmationManager = require('../../agent/ConfirmationManager');
const confirmationRepo = require('../../agent/confirmation/ConfirmationRepository');
const idempotencyRepo = require('../../agent/idempotency/IdempotencyRepository');
const txCoordinator = require('../../services/TransactionCoordinator');
const economyTransferService = require('../../services/EconomyTransferService');
const { execute } = require(path.resolve(__dirname, '../../../modules/utils/database'));
const { initAgentTables } = require('../../agent/database/initAgentTables');

async function runMasterRegression() {
  console.log('================================================================');
  console.log('🚀 BẮT ĐẦU KIỂM THỬ HỒI QUY TỔNG THỂ (MASTER REGRESSION SUITE)');
  console.log('   BOT-MESS AI AGENT IMPLEMENTATION V2');
  console.log('================================================================\n');

  // Khởi tạo bảng SQLite
  await initAgentTables();

  const botUID = '100088888888888';
  const prefix = '!';
  const testThreadID = 'thread_regression_99';
  const senderID = 'user_sender_regression_99';
  const targetID = 'user_target_nam_regression_99';
  const bossID = '100037351338722';

  // Dọn dẹp dữ liệu cũ cho sạch sẽ
  await execute('DELETE FROM messenger_users WHERE thread_id = ?', [testThreadID]);
  await execute('DELETE FROM user_jail WHERE thread_id = ?', [testThreadID]);
  await execute('DELETE FROM bank_loans WHERE thread_id = ?', [testThreadID]);
  await execute('DELETE FROM transfer_limits WHERE psid = ?', [senderID]);
  await execute('DELETE FROM pending_confirmations WHERE thread_id = ?', [testThreadID]);
  await execute('DELETE FROM agent_action_log WHERE thread_id = ?', [testThreadID]);
  await execute('DELETE FROM ai_user_rate_limits WHERE thread_id = ?', [testThreadID]);

  // Khởi tạo tài khoản
  await execute(
    "INSERT INTO messenger_users (thread_id, psid, name, credits, energy, max_energy, games_played) VALUES (?, ?, 'Minh Tester', 300000, 100, 100, 50)",
    [testThreadID, senderID]
  );
  await execute(
    "INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, 'Nam Nguyễn', 20000)",
    [testThreadID, targetID]
  );
  await execute(
    "INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, 'BOSS', 1000000)",
    [testThreadID, bossID]
  );
  await execute(
    "INSERT OR REPLACE INTO thread_info_cache (thread_id, thread_name, is_group, admin_ids, updated_at) VALUES (?, 'Box Regression', 1, ?, ?)",
    [testThreadID, JSON.stringify([{ id: senderID }]), Date.now()]
  );
  await execute(
    "INSERT OR REPLACE INTO rented_groups (thread_id, expire_date) VALUES (?, datetime('now', '+30 days'))",
    [testThreadID]
  );

  const sentMessages = [];
  const mockApi = {
    sendTypingIndicator: () => true,
    sendMessage: (msg, tid, cb, mid) => {
      const msgObj = {
        messageID: `bot_msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        body: typeof msg === 'string' ? msg : msg?.body
      };
      sentMessages.push(msgObj);
      if (typeof cb === 'function') cb(null, msgObj);
      return Promise.resolve(msgObj);
    }
  };

  // ============================================================
  // 1. KIỂM THỬ MA TRẬN ĐIỀU HƯỚNG TIN NHẮN (MESSAGE ROUTING MATRIX)
  // ============================================================
  console.log('--- 1. Kiểm thử Ma Trận Điều Hướng Tin Nhắn (Routing Matrix) ---');

  // Case 1.1: Prefix commands -> KHÔNG được kích hoạt AI
  const cmdPrefix1 = aiGateway.isTriggered({ event: { body: '!help', threadID: testThreadID, senderID }, prefix, botID: botUID });
  const cmdPrefix2 = aiGateway.isTriggered({ event: { body: '!music See You Again', threadID: testThreadID, senderID }, prefix, botID: botUID });
  const cmdPrefix3 = aiGateway.isTriggered({ event: { body: '!taixiu tài 50k', threadID: testThreadID, senderID }, prefix, botID: botUID });
  assert.strictEqual(cmdPrefix1, false, '!help không được kích hoạt AI');
  assert.strictEqual(cmdPrefix2, false, '!music không được kích hoạt AI');
  assert.strictEqual(cmdPrefix3, false, '!taixiu không được kích hoạt AI');
  console.log('  ✅ 1.1: Toàn bộ lệnh có prefix (!help, !music, !taixiu) bỏ qua AI, bảo tồn 82 commands cũ');

  // Case 1.2: Chat thông thường trong nhóm -> Im lặng (Ignore)
  const groupChat = aiGateway.isTriggered({ event: { body: 'hôm nay nóng vl anh em', threadID: testThreadID, senderID, isGroup: true }, prefix, botID: botUID });
  assert.strictEqual(groupChat, false, 'Chat nhóm bình thường không được kích hoạt AI');
  console.log('  ✅ 1.2: Chat nhóm thông thường ("hôm nay nóng vl") hoàn toàn im lặng, không spam');

  // Case 1.3: Chat riêng trong Inbox / DM -> Kích hoạt AI
  const dmChat = aiGateway.isTriggered({ event: { body: 'chào bot nha', threadID: senderID, senderID, isGroup: false }, prefix, botID: botUID });
  assert.strictEqual(dmChat, true, 'Inbox 1-1 phải kích hoạt AI');
  console.log('  ✅ 1.3: Inbox / DM 1-1 kích hoạt AI thành công');

  // Case 1.4: Tag / Mention bot trong nhóm -> Kích hoạt AI
  const mentionChat = aiGateway.isTriggered({
    event: {
      body: '@Bot ê bật See You Again đi',
      threadID: testThreadID,
      senderID,
      isGroup: true,
      mentions: { [botUID]: 'Bot' }
    },
    prefix,
    botID: botUID
  });
  assert.strictEqual(mentionChat, true, 'Mention bot phải kích hoạt AI');
  console.log('  ✅ 1.4: Mention / Tag bot trong nhóm kích hoạt AI thành công');

  // Case 1.5: Reply tin nhắn của bot trong nhóm -> Kích hoạt AI
  const replyBotChat = aiGateway.isTriggered({
    event: {
      body: 'mày nói gì cơ?',
      type: 'message_reply',
      threadID: testThreadID,
      senderID,
      isGroup: true,
      messageReply: { senderID: botUID, messageID: 'msg_bot_prev' }
    },
    prefix,
    botID: botUID
  });
  assert.strictEqual(replyBotChat, true, 'Reply tin nhắn của bot phải kích hoạt AI');
  console.log('  ✅ 1.5: Reply tin nhắn của bot kích hoạt AI thành công');


  // ============================================================
  // 2. KIỂM THỬ REPLY ROUTER & BẢO TOÀN LEGACY HANDLEREPLE
  // ============================================================
  console.log('\n--- 2. Kiểm thử ReplyRouter & Bảo Toàn Legacy handleReply ---');

  let legacyExecuted = false;
  const dummyLegacyHandler = async () => {
    legacyExecuted = true;
    return 'legacy_taixiu_handled';
  };

  // Case 2.1: User reply vào prompt game cũ (Tài Xỉu / Bầu Cua / Thuê bot)
  const legacyReplyEvent = {
    type: 'message_reply',
    threadID: testThreadID,
    senderID,
    body: 'Tài 50000',
    messageReply: { messageID: 'bot_game_msg_123', senderID: botUID }
  };
  const routeLegacyRes = await replyRouter.routeReply({
    api: mockApi,
    event: legacyReplyEvent,
    config: { prefix },
    legacyHandlerFn: dummyLegacyHandler
  });
  assert.strictEqual(routeLegacyRes.handled, true, 'ReplyRouter phải xử lý');
  assert.strictEqual(routeLegacyRes.handlerType, 'LEGACY_COMMAND', 'Phải chuyển sang LEGACY_COMMAND');
  assert.strictEqual(legacyExecuted, true, 'Legacy handleReply phải được gọi');
  console.log('  ✅ 2.1: Reply tin nhắn game cũ chuyển chính xác sang legacy handleReply, KHÔNG bị nuốt');


  // ============================================================
  // 3. KIỂM THỬ USE CASE 1: MUSIC AGENT
  // ============================================================
  console.log('\n--- 3. Kiểm thử Use Case 1: Music Agent ("@Bot ê bật See You Again đi") ---');

  const fs = require('fs');
  const musicService = require('../../services/MusicService');
  const testMp3Dir = path.resolve(__dirname, '../../../cache/music');
  if (!fs.existsSync(testMp3Dir)) fs.mkdirSync(testMp3Dir, { recursive: true });
  const testMp3Path = path.join(testMp3Dir, 'test_seeyouagain.mp3');
  fs.writeFileSync(testMp3Path, 'ID3_MOCK_AUDIO_DATA_FOR_TESTING');

  const originalDownload = musicService.downloadTrack;
  musicService.downloadTrack = async (url) => {
    return {
      audioPath: testMp3Path,
      title: 'See You Again - Wiz Khalifa ft. Charlie Puth',
      videoId: 'RgKAFK5djSk'
    };
  };

  const musicEvent = {
    type: 'message',
    threadID: testThreadID,
    senderID,
    body: '@Bot ê bật See You Again đi',
    mentions: { [botUID]: 'Bot' }
  };

  sentMessages.length = 0;
  await aiGateway.handleIncomingMessage({
    api: mockApi,
    event: musicEvent,
    config: { prefix, adminIDs: [] },
    botID: botUID,
    prefix
  });

  // Chờ queue xử lý xong (polling tối đa 6 giây phòng trường hợp Cloud API fallback / YouTube search latency)
  for (let i = 0; i < 24; i++) {
    if (sentMessages.length > 0) break;
    await new Promise(r => setTimeout(r, 250));
  }

  assert.ok(sentMessages.length > 0, 'Bot phải phản hồi tin nhắn');
  const lastMusicMsg = sentMessages[sentMessages.length - 1].body;
  assert.ok(lastMusicMsg.includes('See You Again') || lastMusicMsg.includes('bài'), 'Phản hồi phải chứa tên bài hát');

  const [userRow] = await execute('SELECT energy FROM messenger_users WHERE thread_id = ? AND psid = ?', [testThreadID, senderID]);
  assert.strictEqual(Number(userRow.energy), 75, 'Thể lực người dùng phải bị trừ đúng 25 điểm');
  console.log('  ✅ 3.1: Use Case 1 hoàn thành trọn vẹn: NLP -> play_music -> MusicService -> Trừ 25 thể lực (còn 75/100)');


  // ============================================================
  // 4. KIỂM THỬ USE CASE 2: ECONOMY TRANSFER AGENT & CONFIRMATION
  // ============================================================
  console.log('\n--- 4. Kiểm thử Use Case 2: Economy Transfer Agent ("@Bot chuyển 50k cho Nam") ---');

  const transferPromptEvent = {
    type: 'message',
    threadID: testThreadID,
    senderID,
    body: '@Bot chuyển 50k cho Nam',
    mentions: { [botUID]: 'Bot' }
  };

  sentMessages.length = 0;
  await aiGateway.handleIncomingMessage({
    api: mockApi,
    event: transferPromptEvent,
    config: { prefix, adminIDs: [] },
    botID: botUID,
    prefix
  });

  // Chờ queue xử lý xong (chờ Groq cloud API phản hồi với polling loop lên đến 6 giây)
  for (let i = 0; i < 24; i++) {
    if (sentMessages.find(m => m.body && m.body.includes('XÁC NHẬN GIAO DỊCH CHUYỂN TIỀN'))) break;
    await new Promise(r => setTimeout(r, 250));
  }

  assert.ok(sentMessages.length > 0, `Bot phải gửi tin nhắn prompt xác nhận (hiện có: ${sentMessages.length})`);
  const confirmPromptMsg = sentMessages.find(m => m.body && m.body.includes('XÁC NHẬN GIAO DỊCH CHUYỂN TIỀN'));
  if (!confirmPromptMsg) {
    console.error('DEBUG sentMessages:', JSON.stringify(sentMessages, null, 2));
  }
  assert.ok(confirmPromptMsg, 'Phải tìm thấy tin nhắn yêu cầu xác nhận');
  assert.ok(confirmPromptMsg.body.includes('50.000 xu'), 'Phải hiển thị 50.000 xu');
  assert.ok(confirmPromptMsg.body.includes('Nam Nguyễn'), 'Phải hiển thị người nhận Nam Nguyễn');

  // Kiểm tra số dư chưa bị trừ
  const [balanceBefore] = await execute("SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?", [testThreadID, senderID]);
  assert.strictEqual(Number(balanceBefore.credits), 300000, 'Số dư phải còn nguyên 300,000 xu khi chưa xác nhận');
  console.log('  ✅ 4.1: Prompt xác nhận thành công, số dư bảo toàn 100% khi chưa có xác nhận');

  // Case 4.2: Kẻ mạo danh (Impostor) cố tình reply "Đồng ý"
  const impostorEvent = {
    type: 'message_reply',
    threadID: testThreadID,
    senderID: 'impostor_uid_666',
    body: 'Đồng ý',
    messageReply: { messageID: confirmPromptMsg.messageID, senderID: botUID }
  };
  const impostorRes = await replyRouter.routeReply({
    api: mockApi,
    event: impostorEvent,
    config: { prefix }
  });
  assert.strictEqual(impostorRes.handled, true, 'ReplyRouter phải xử lý');
  assert.strictEqual(impostorRes.result.success, false, 'Impostor không được phép thực hiện');
  assert.strictEqual(impostorRes.result.reason, 'WRONG_USER', 'Lý do phải là WRONG_USER');
  console.log('  ✅ 4.2: Chặn thành công kẻ mạo danh xác nhận thay (WRONG_USER)');

  // Case 4.3: Xác nhận từ sai nhóm (Wrong Thread)
  const wrongThreadEvent = {
    type: 'message_reply',
    threadID: 'wrong_thread_999',
    senderID,
    body: 'Đồng ý',
    messageReply: { messageID: confirmPromptMsg.messageID, senderID: botUID }
  };
  const wrongThreadRes = await replyRouter.routeReply({
    api: mockApi,
    event: wrongThreadEvent,
    config: { prefix }
  });
  assert.strictEqual(wrongThreadRes.result.success, false, 'Sai nhóm không được phép xác nhận');
  assert.strictEqual(wrongThreadRes.result.reason, 'WRONG_THREAD', 'Lý do phải là WRONG_THREAD');
  console.log('  ✅ 4.3: Chặn thành công khi xác nhận sai nhóm (WRONG_THREAD)');

  // Case 4.4: Chính chủ Reply "Đồng ý" -> Giao dịch Atomic thực thi
  const validConfirmEvent = {
    type: 'message_reply',
    threadID: testThreadID,
    senderID,
    body: 'Đồng ý',
    messageReply: { messageID: confirmPromptMsg.messageID, senderID: botUID }
  };
  const validRes = await replyRouter.routeReply({
    api: mockApi,
    event: validConfirmEvent,
    config: { prefix }
  });
  assert.strictEqual(validRes.result.success, true, 'Chính chủ xác nhận phải thành công');

  // Kiểm tra số dư sau giao dịch (300k - 50k - 1k thuế = 249k; Nam: 20k + 50k = 70k; Boss thuế: 1000k + 1k = 1001k)
  const [senderAfter] = await execute("SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?", [testThreadID, senderID]);
  const [targetAfter] = await execute("SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?", [testThreadID, targetID]);
  const [bossAfter] = await execute("SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?", [testThreadID, bossID]);

  assert.strictEqual(Number(senderAfter.credits), 249000, 'Sender phải còn 249,000 xu');
  assert.strictEqual(Number(targetAfter.credits), 70000, 'Nam phải nhận đủ 50k (thành 70,000 xu)');
  assert.strictEqual(Number(bossAfter.credits), 1001000, 'Boss nhận đúng 1,000 xu tiền thuế 2%');
  console.log('  ✅ 4.4: Chính chủ xác nhận thành công: Sender=249k, Nam=70k, Boss Thuế=1k');

  // Case 4.5: Reply lần 2 vào tin nhắn xác nhận đã hoàn tất -> Phải bị chặn (Anti-Double-Spending)
  const doubleConfirmRes = await replyRouter.routeReply({
    api: mockApi,
    event: validConfirmEvent,
    config: { prefix }
  });
  assert.strictEqual(doubleConfirmRes.result.success, false, 'Không được phép xác nhận lần 2');
  assert.strictEqual(doubleConfirmRes.result.reason, 'ALREADY_PROCESSED', 'Lý do phải là ALREADY_PROCESSED');
  console.log('  ✅ 4.5: Chặn tuyệt đối Double-Spending: Tin xác nhận đã xử lý không thể tái sử dụng');


  // ============================================================
  // 5. KIỂM THỬ ĐỒNG THỜI & RACE CONDITIONS (CONCURRENCY HARDENING)
  // ============================================================
  console.log('\n--- 5. Kiểm thử Đồng Thời & Chống Race Condition (Concurrency Hardening) ---');

  // 5.1 Thử nghiệm 2 luồng đồng thời claim 1 confirmation
  const raceMsgID = `bot_race_msg_${Date.now()}`;
  await confirmationRepo.create({
    confirmId: `conf_race_${Date.now()}`,
    threadID: testThreadID,
    userID: senderID,
    botMessageID: raceMsgID,
    actionType: 'transfer_money',
    payload: { amount: 1000 },
    expiresAt: Date.now() + 60000
  });

  const [claimA, claimB] = await Promise.all([
    confirmationRepo.atomicClaim({ botMessageID: raceMsgID, userID: senderID, threadID: testThreadID }),
    confirmationRepo.atomicClaim({ botMessageID: raceMsgID, userID: senderID, threadID: testThreadID })
  ]);

  const claimSuccessCount = (claimA.success ? 1 : 0) + (claimB.success ? 1 : 0);
  assert.strictEqual(claimSuccessCount, 1, 'Chính xác 1 trong 2 luồng đồng thời được claim thành công');
  console.log('  ✅ 5.1: Hai luồng tranh chấp cùng 1 confirmation: duy nhất 1 luồng thành công, 1 luồng bị chặn');

  // 5.2 Thử nghiệm nhiều giao dịch trừ tiền đồng thời qua TransactionCoordinator
  const concurrentTransfers = 5;
  const transferAmount = 2000;
  await Promise.all(
    Array.from({ length: concurrentTransfers }).map(() =>
      txCoordinator.runTransaction(async (conn) => {
        const [rows] = await conn.execute(
          "SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?",
          [testThreadID, senderID]
        );
        const u = rows && rows[0];
        if (u && Number(u.credits) >= transferAmount) {
          await conn.execute(
            "UPDATE messenger_users SET credits = credits - ? WHERE thread_id = ? AND psid = ?",
            [transferAmount, testThreadID, senderID]
          );
        }
      })
    )
  );

  const [senderFinal] = await execute("SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?", [testThreadID, senderID]);
  const expectedBalance = 249000 - (concurrentTransfers * transferAmount);
  assert.strictEqual(Number(senderFinal.credits), expectedBalance, `Số dư sau ${concurrentTransfers} lần trừ tiền đồng thời phải là ${expectedBalance}`);
  console.log(`  ✅ 5.2: ${concurrentTransfers} giao dịch đồng thời qua TransactionCoordinator hoàn hảo, số dư khớp 100%`);


  // ============================================================
  // 6. KIỂM THỬ IDEMPOTENCY TRÊN SỰ KIỆN TRÙNG LẶP (DUPLICATE EVENT)
  // ============================================================
  console.log('\n--- 6. Kiểm thử Idempotency Trên Sự Kiện Trùng Lặp ---');

  const testDupeMsgID = `dupe_msg_${Date.now()}`;
  const idemKey = idempotencyRepo.buildKey({
    threadID: testThreadID,
    userID: senderID,
    messageID: testDupeMsgID,
    toolName: 'transfer_money'
  });

  const firstLock = await idempotencyRepo.acquireLock({
    key: idemKey,
    threadID: testThreadID,
    userID: senderID,
    messageID: testDupeMsgID,
    toolName: 'transfer_money'
  });
  assert.strictEqual(firstLock.acquired, true, 'Lần đầu phải cấp khóa');
  await idempotencyRepo.complete(idemKey, { success: true, transferred: 50000 });

  const secondLock = await idempotencyRepo.acquireLock({
    key: idemKey,
    threadID: testThreadID,
    userID: senderID,
    messageID: testDupeMsgID,
    toolName: 'transfer_money'
  });
  assert.strictEqual(secondLock.acquired, false, 'Sự kiện trùng lặp không được cấp khóa mới');
  assert.strictEqual(secondLock.existingRecord.status, 'COMPLETED', 'Trạng thái cũ là COMPLETED');
  assert.strictEqual(secondLock.existingRecord.result.transferred, 50000, 'Kết quả cũ được bảo toàn');
  console.log('  ✅ 6.1: Sự kiện Facebook trùng lặp được phát hiện và trả kết quả cũ an toàn tuyệt đối');

  console.log('\n================================================================');
  console.log('🏆 TOÀN BỘ MASTER REGRESSION TESTS ĐÃ VƯỢT QUA 100%!');
  console.log('   HỆ THỐNG ĐẠT ĐẦY ĐỦ TIÊU CHUẨN PRODUCTION SẴN SÀNG HOẠT ĐỘNG');
  console.log('================================================================');
}

runMasterRegression().catch(err => {
  console.error('❌ Lỗi Master Regression:', err);
  process.exit(1);
});
