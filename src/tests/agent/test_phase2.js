const assert = require('assert');
const path = require('path');
const { initAgentTables } = require('../../agent/database/initAgentTables');
const confirmationRepo = require('../../agent/confirmation/ConfirmationRepository');
const confirmationManager = require('../../agent/ConfirmationManager');
const idempotencyRepo = require('../../agent/idempotency/IdempotencyRepository');
const replyRouter = require('../../agent/routing/ReplyRouter');

async function runPhase2Tests() {
  console.log('🧪 BẮT ĐẦU KIỂM THỬ TỰ ĐỘNG: PHASE 2 — REPLY ROUTER, CONFIRMATION & IDEMPOTENCY\n');

  // ============================================================
  // 1. Khởi tạo database tables
  // ============================================================
  console.log('--- 1. Kiểm thử khởi tạo bảng SQLite ---');
  await initAgentTables();
  console.log('  ✅ Các bảng pending_confirmations và agent_action_log đã sẵn sàng trong SQLite');

  // ============================================================
  // 2. Kiểm thử ConfirmationRepository & Atomic Claim
  // ============================================================
  console.log('\n--- 2. Kiểm thử ConfirmationRepository & Atomic Claim ---');
  const testMsgId = `bot_msg_${Date.now()}`;
  const testUserId = 'user_test_999';
  const testThreadId = 'thread_test_888';

  // 2.1 Tạo confirmation
  await confirmationRepo.create({
    confirmId: `conf_test_01_${Date.now()}`,
    threadID: testThreadId,
    userID: testUserId,
    botMessageID: testMsgId,
    actionType: 'transfer_money',
    payload: { amount: 50000, recipient: 'Nam' },
    expiresAt: Date.now() + 10000
  });

  const created = await confirmationRepo.findByBotMessageId(testMsgId);
  assert.ok(created, 'Phải tìm thấy confirmation theo botMessageID');
  assert.strictEqual(created.status, 'PENDING', 'Trạng thái ban đầu phải là PENDING');
  assert.strictEqual(created.payload.amount, 50000, 'Payload phải parse đúng amount 50000');
  console.log('  ✅ Tạo và đọc pending confirmation thành công');

  // 2.2 Wrong user claim -> REJECT
  const wrongUserClaim = await confirmationRepo.atomicClaim({
    botMessageID: testMsgId,
    userID: 'wrong_user_111',
    threadID: testThreadId
  });
  assert.strictEqual(wrongUserClaim.success, false, 'Người dùng khác không được phép claim');
  assert.strictEqual(wrongUserClaim.reason, 'WRONG_USER', 'Lý do từ chối phải là WRONG_USER');
  console.log('  ✅ Chặn thành công khi sai user: WRONG_USER');

  // 2.3 Wrong thread claim -> REJECT
  const wrongThreadClaim = await confirmationRepo.atomicClaim({
    botMessageID: testMsgId,
    userID: testUserId,
    threadID: 'wrong_thread_222'
  });
  assert.strictEqual(wrongThreadClaim.success, false, 'Sai thread không được phép claim');
  assert.strictEqual(wrongThreadClaim.reason, 'WRONG_THREAD', 'Lý do từ chối phải là WRONG_THREAD');
  console.log('  ✅ Chặn thành công khi sai thread: WRONG_THREAD');

  // 2.4 Valid claim -> SUCCESS
  const validClaim = await confirmationRepo.atomicClaim({
    botMessageID: testMsgId,
    userID: testUserId,
    threadID: testThreadId
  });
  assert.strictEqual(validClaim.success, true, 'Claim hợp lệ phải thành công');
  assert.strictEqual(validClaim.record.status, 'PENDING', 'Record ban đầu là PENDING');
  console.log('  ✅ Atomic claim hợp lệ thành công (chuyển trạng thái sang CLAIMED)');

  // 2.5 Double claim (Race condition) -> REJECT
  const doubleClaim = await confirmationRepo.atomicClaim({
    botMessageID: testMsgId,
    userID: testUserId,
    threadID: testThreadId
  });
  assert.strictEqual(doubleClaim.success, false, 'Không được phép claim lần 2');
  assert.strictEqual(doubleClaim.reason, 'ALREADY_PROCESSED', 'Lý do từ chối phải là ALREADY_PROCESSED');
  console.log('  ✅ Chống Race Condition tuyệt đối: Không thể claim 2 lần cùng một confirmation');

  // 2.6 Expired confirmation -> REJECT
  const expiredMsgId = `bot_msg_expired_${Date.now()}`;
  await confirmationRepo.create({
    confirmId: `conf_test_expired_${Date.now()}`,
    threadID: testThreadId,
    userID: testUserId,
    botMessageID: expiredMsgId,
    actionType: 'transfer_money',
    payload: { amount: 10000 },
    expiresAt: Date.now() - 5000 // Đã hết hạn 5 giây trước
  });

  const expiredClaim = await confirmationRepo.atomicClaim({
    botMessageID: expiredMsgId,
    userID: testUserId,
    threadID: testThreadId
  });
  assert.strictEqual(expiredClaim.success, false, 'Hết hạn không được phép claim');
  assert.strictEqual(expiredClaim.reason, 'EXPIRED', 'Lý do từ chối phải là EXPIRED');
  console.log('  ✅ Kiểm tra hết hạn thành công: EXPIRED');

  // ============================================================
  // 3. Kiểm thử ConfirmationManager Flow
  // ============================================================
  console.log('\n--- 3. Kiểm thử ConfirmationManager Flow ---');
  let executorExecuted = false;
  confirmationManager.registerExecutor('test_action', async (record, api, event) => {
    executorExecuted = true;
    return { ok: true, executedPayload: record.payload };
  });

  // Mock API
  const sentMessages = [];
  const mockApi = {
    sendMessage: (msg, tid, cb, mid) => {
      const msgObj = { messageID: `mock_bot_msg_${Date.now()}_${Math.random()}`, text: msg };
      sentMessages.push(msgObj);
      if (typeof cb === 'function') cb(null, msgObj);
      return Promise.resolve(msgObj);
    }
  };

  // 3.1 Request confirmation
  const req = await confirmationManager.requestConfirmation({
    threadID: testThreadId,
    userID: testUserId,
    actionType: 'test_action',
    payload: { testKey: 'testVal' },
    promptMessage: 'Xác nhận thực hiện test?',
    api: mockApi
  });
  assert.ok(req.botMessageID, 'Phải có botMessageID');
  console.log('  ✅ ConfirmationManager tạo prompt xác nhận thành công');

  // 3.2 User reply "Đồng ý"
  const replyEvent = {
    type: 'message_reply',
    threadID: testThreadId,
    senderID: testUserId,
    messageID: 'user_reply_msg_1',
    body: 'Đồng ý',
    messageReply: { messageID: req.botMessageID, senderID: 'bot_uid' }
  };

  const replyRes = await confirmationManager.handleReply({ api: mockApi, event: replyEvent });
  assert.strictEqual(replyRes.handled, true, 'Phải bắt và xử lý reply');
  assert.strictEqual(replyRes.success, true, 'Xử lý reply phải thành công');
  assert.strictEqual(executorExecuted, true, 'Executor đăng ký phải được gọi');
  console.log('  ✅ ConfirmationManager xử lý reply "Đồng ý" và gọi Executor thành công');

  // ============================================================
  // 4. Kiểm thử IdempotencyRepository
  // ============================================================
  console.log('\n--- 4. Kiểm thử IdempotencyRepository ---');
  const testMsgId4 = `m1_${Date.now()}`;
  const idemKey = idempotencyRepo.buildKey({
    threadID: 't1',
    userID: 'u1',
    messageID: testMsgId4,
    toolName: 'transfer_money'
  });

  // 4.1 Acquire lock lần đầu -> thành công
  const lock1 = await idempotencyRepo.acquireLock({
    key: idemKey,
    threadID: 't1',
    userID: 'u1',
    messageID: testMsgId4,
    toolName: 'transfer_money'
  });
  assert.strictEqual(lock1.acquired, true, 'Lần đầu acquire lock phải thành công');
  console.log('  ✅ Lấy khóa idempotency lần đầu thành công');

  // 4.2 Complete
  await idempotencyRepo.complete(idemKey, { transferred: true, txId: 999 });

  // 4.3 Acquire lock lần 2 (Duplicate Event) -> bị chặn và trả kết quả cũ
  const lock2 = await idempotencyRepo.acquireLock({
    key: idemKey,
    threadID: 't1',
    userID: 'u1',
    messageID: testMsgId4,
    toolName: 'transfer_money'
  });
  assert.strictEqual(lock2.acquired, false, 'Sự kiện trùng lặp không được cấp khóa mới');
  assert.strictEqual(lock2.existingRecord.status, 'COMPLETED', 'Trạng thái cũ là COMPLETED');
  assert.strictEqual(lock2.existingRecord.result.transferred, true, 'Kết quả cũ được bảo toàn');
  console.log('  ✅ Chặn duplicate event và trả kết quả idempotent thành công');

  // ============================================================
  // 5. Kiểm thử ReplyRouter (AI Confirmation vs Legacy Command)
  // ============================================================
  console.log('\n--- 5. Kiểm thử ReplyRouter ---');
  let legacyCalled = false;
  const legacyHandler = async () => {
    legacyCalled = true;
    return 'legacy_ok';
  };

  // Case 5.1: Reply vào tin nhắn không phải của AI -> Chuyển sang Legacy Handler
  const nonAiReply = {
    type: 'message_reply',
    threadID: testThreadId,
    senderID: testUserId,
    body: '1',
    messageReply: { messageID: 'non_ai_message_id_999' }
  };
  const routerRes1 = await replyRouter.routeReply({
    api: mockApi,
    event: nonAiReply,
    legacyHandlerFn: legacyHandler
  });
  assert.strictEqual(routerRes1.handled, true, 'Router phải phân luồng thành công');
  assert.strictEqual(routerRes1.handlerType, 'LEGACY_COMMAND', 'Phải chuyển sang LEGACY_COMMAND');
  assert.strictEqual(legacyCalled, true, 'Legacy handler phải được thực thi');
  console.log('  ✅ Case 5.1: Reply thông thường chuyển đúng sang Legacy handleReply, KHÔNG bị nuốt');

  console.log('\n🎉 TOÀN BỘ KIỂM THỬ PHASE 2 ĐÃ VƯỢT QUA 100%!');
}

runPhase2Tests().catch(err => {
  console.error('❌ Lỗi kiểm thử Phase 2:', err);
  process.exit(1);
});
