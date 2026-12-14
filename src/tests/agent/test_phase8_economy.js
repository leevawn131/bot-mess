process.env.NODE_ENV = 'test';
const assert = require('assert');
const path = require('path');
const aiGateway = require('../../agent/AIGateway');
const replyRouter = require('../../agent/routing/ReplyRouter');
const confirmationManager = require('../../agent/ConfirmationManager');
const confirmationRepo = require('../../agent/confirmation/ConfirmationRepository');
const { execute } = require(path.resolve(__dirname, '../../../modules/utils/database'));

async function runPhase8Tests() {
  console.log('🧪 BẮT ĐẦU KIỂM THỬ TỰ ĐỘNG: PHASE 8 — ECONOMY AGENT (TEST CASE 2)\n');

  const testThreadID = 'thread_economy_test_88';
  const senderID = 'user_sender_88';
  const targetID = 'user_target_nam_88';
  const botUID = '100088888888888';
  const bossID = '100037351338722';

  // 1. Chuẩn bị dữ liệu tài khoản
  await execute('DELETE FROM messenger_users WHERE thread_id = ?', [testThreadID]);
  await execute('DELETE FROM user_jail WHERE thread_id = ?', [testThreadID]);
  await execute('DELETE FROM bank_loans WHERE thread_id = ?', [testThreadID]);
  await execute('DELETE FROM transfer_limits WHERE psid = ?', [senderID]);
  await execute('DELETE FROM pending_confirmations WHERE thread_id = ?', [testThreadID]);

  // Sender có 200,000 xu, Target (Nam) có 10,000 xu, Boss có 1,000,000 xu
  await execute(
    "INSERT INTO messenger_users (thread_id, psid, name, credits, games_played) VALUES (?, ?, 'Minh Sender', 200000, 20)",
    [testThreadID, senderID]
  );
  await execute(
    "INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, 'Nam Hoàng', 10000)",
    [testThreadID, targetID]
  );
  await execute(
    "INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, 'BOSS', 1000000)",
    [testThreadID, bossID]
  );
  await execute(
    "INSERT OR REPLACE INTO thread_info_cache (thread_id, thread_name, is_group, admin_ids, updated_at) VALUES (?, 'Box Giao Dịch', 1, ?, ?)",
    [testThreadID, JSON.stringify([{ id: senderID }]), Date.now()]
  );
  await execute(
    "INSERT OR REPLACE INTO rented_groups (thread_id, expire_date) VALUES (?, datetime('now', '+30 days'))",
    [testThreadID]
  );

  const sentMessages = [];
  const mockApi = {
    sendTypingIndicator: (tid) => true,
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
  // Step 1: User gửi yêu cầu "chuyển 50k cho Nam"
  // ============================================================
  console.log('--- 1. Người dùng yêu cầu: "@Bot chuyển 50k cho Nam" ---');
  const transferMsgEvent = {
    type: 'message',
    threadID: testThreadID,
    senderID,
    messageID: 'user_req_transfer_01',
    body: '@Bot chuyển 50k cho Nam',
    mentions: { [botUID]: 'Bot' },
    isGroup: true
  };

  const handled = await aiGateway.handleIncomingMessage({
    api: mockApi,
    event: transferMsgEvent,
    config: { prefix: '!', adminIDs: [senderID] },
    botID: botUID
  });

  assert.strictEqual(handled, true, 'AIGateway phải tiếp nhận yêu cầu chuyển tiền');

  // Chờ queue xử lý xong
  await new Promise(r => setTimeout(r, 600));

  // Kiểm tra tin nhắn xác nhận được bot gửi ra
  assert.ok(sentMessages.length > 0, 'Bot phải gửi tin nhắn xác nhận');
  const confirmPromptMsg = sentMessages.find(m => m.body && m.body.includes('XÁC NHẬN GIAO DỊCH CHUYỂN TIỀN'));
  assert.ok(confirmPromptMsg, 'Phải tìm thấy tin nhắn yêu cầu xác nhận');
  console.log('  📩 Prompt xác nhận từ bot:\n' + confirmPromptMsg.body);

  // Đảm bảo số dư CHƯA hề bị trừ
  const [balanceBeforeConfirm] = await execute('SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?', [testThreadID, senderID]);
  assert.strictEqual(Number(balanceBeforeConfirm.credits), 200000, 'Số dư phải còn nguyên 200,000 xu khi chưa xác nhận!');
  console.log('  ✅ Đảm bảo an toàn tài chính: Chưa có xu nào bị trừ khi chưa xác nhận');

  // ============================================================
  // Step 2: Người khác cố tình reply "Đồng ý" thay -> Bị chặn
  // ============================================================
  console.log('\n--- 2. Kiểm thử Người Lạ cố tình xác nhận thay ---');
  const impostorReplyEvent = {
    type: 'message_reply',
    threadID: testThreadID,
    senderID: 'impostor_uid_999',
    messageID: 'impostor_msg_01',
    body: 'Đồng ý',
    messageReply: { messageID: confirmPromptMsg.messageID, senderID: botUID }
  };

  sentMessages.length = 0;
  const impostorRoute = await replyRouter.routeReply({
    api: mockApi,
    event: impostorReplyEvent,
    config: { prefix: '!' }
  });

  assert.strictEqual(impostorRoute.handled, true, 'ReplyRouter phải xử lý');
  assert.strictEqual(impostorRoute.result.success, false, 'Không được phép thực hiện');
  assert.strictEqual(impostorRoute.result.reason, 'WRONG_USER', 'Lý do phải là WRONG_USER');
  console.log('  ✅ Chặn thành công người lạ xác nhận thay (WRONG_USER)');

  // ============================================================
  // Step 3: Chính chủ reply "Đồng ý" -> Giao dịch thành công
  // ============================================================
  console.log('\n--- 3. Chính chủ Reply "Đồng ý" ---');
  const validReplyEvent = {
    type: 'message_reply',
    threadID: testThreadID,
    senderID,
    messageID: 'valid_confirm_msg_01',
    body: 'Đồng ý',
    messageReply: { messageID: confirmPromptMsg.messageID, senderID: botUID }
  };

  sentMessages.length = 0;
  const validRoute = await replyRouter.routeReply({
    api: mockApi,
    event: validReplyEvent,
    config: { prefix: '!' }
  });

  assert.strictEqual(validRoute.handled, true, 'ReplyRouter phải bắt được reply');
  assert.strictEqual(validRoute.result.success, true, 'Giao dịch phải thành công');

  // Kiểm tra số dư sau giao dịch trong SQLite
  // Chuyển 50k, thuế 2% = 1k -> Tổng trừ: 51k
  const [senderAfter] = await execute('SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?', [testThreadID, senderID]);
  const [targetAfter] = await execute('SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?', [testThreadID, targetID]);
  const [bossAfter] = await execute('SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?', [testThreadID, bossID]);

  assert.strictEqual(Number(senderAfter.credits), 149000, 'Sender phải còn 149,000 xu (200k - 51k)');
  assert.strictEqual(Number(targetAfter.credits), 60000, 'Target (Nam) phải nhận được 50k thành 60,000 xu');
  assert.strictEqual(Number(bossAfter.credits), 1001000, 'Quỹ Boss nhận 1,000 xu thuế 2%');
  console.log('  ✅ Giao dịch thực thi atomic thành công: Sender=149k, Nam=60k, Boss Thuế=1k');

  // ============================================================
  // Step 4: Duplicate Reply (Reply lần nữa vào tin nhắn cũ) -> Bị chặn
  // ============================================================
  console.log('\n--- 4. Kiểm thử Reply lần 2 vào tin nhắn đã xử lý ---');
  sentMessages.length = 0;
  const duplicateRoute = await replyRouter.routeReply({
    api: mockApi,
    event: validReplyEvent,
    config: { prefix: '!' }
  });

  assert.strictEqual(duplicateRoute.handled, true, 'Phải bắt được');
  assert.strictEqual(duplicateRoute.result.success, false, 'Không được phép thực hiện lần 2');
  console.log('  ✅ Chặn duplicate execution thành công, ngăn chặn hoàn toàn double-spending!');

  // Dọn dẹp dữ liệu
  await execute('DELETE FROM messenger_users WHERE thread_id = ?', [testThreadID]);
  await execute('DELETE FROM pending_confirmations WHERE thread_id = ?', [testThreadID]);

  console.log('\n🎉 TOÀN BỘ KIỂM THỬ PHASE 8 ĐÃ VƯỢT QUA 100%!');
  process.exit(0);
}

runPhase8Tests().catch(err => {
  console.error('❌ Lỗi kiểm thử Phase 8:', err);
  process.exit(1);
});
