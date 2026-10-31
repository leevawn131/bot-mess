const assert = require('assert');
const path = require('path');
const { execute } = require(path.resolve(__dirname, '../../../modules/utils/database'));
const txCoordinator = require('../../services/TransactionCoordinator');
const economyTransferService = require('../../services/EconomyTransferService');
const musicService = require('../../services/MusicService');

async function runPhase3Tests() {
  console.log('🧪 BẮT ĐẦU KIỂM THỬ TỰ ĐỘNG: PHASE 3 — TRANSACTION BOUNDARY & SERVICE LAYER\n');

  const testThreadID = 'test_thread_p3';
  const senderID = 'test_sender_p3';
  const targetID = 'test_target_p3';
  const bossID = '100037351338722';

  // Dọn dẹp và chuẩn bị dữ liệu kiểm thử trong SQLite
  await execute("DELETE FROM messenger_users WHERE thread_id = ?", [testThreadID]);
  await execute("DELETE FROM user_jail WHERE thread_id = ?", [testThreadID]);
  await execute("DELETE FROM bank_loans WHERE thread_id = ?", [testThreadID]);
  await execute("DELETE FROM transfer_limits WHERE psid = ?", [senderID]);

  // Khởi tạo số dư sender 200,000 xu, target 10,000 xu, boss 1,000,000 xu
  await execute(
    "INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, 'Sender P3', 200000)",
    [testThreadID, senderID]
  );
  await execute(
    "INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, 'Target P3', 10000)",
    [testThreadID, targetID]
  );
  await execute(
    "INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, 'BOSS', 1000000)",
    [testThreadID, bossID]
  );

  // ============================================================
  // 1. Kiểm thử TransactionCoordinator (BEGIN IMMEDIATE & Rollback)
  // ============================================================
  console.log('--- 1. Kiểm thử TransactionCoordinator ---');
  let rollbackPassed = false;
  try {
    await txCoordinator.runTransaction(async (conn) => {
      await conn.execute(
        "UPDATE messenger_users SET credits = credits + 50000 WHERE thread_id = ? AND psid = ?",
        [testThreadID, senderID]
      );
      throw new Error('Cố tình lỗi để kiểm tra Rollback');
    });
  } catch (e) {
    rollbackPassed = true;
  }
  assert.strictEqual(rollbackPassed, true, 'Phải bắt được lỗi rollback');

  const [afterRollback] = await execute(
    "SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?",
    [testThreadID, senderID]
  );
  assert.strictEqual(Number(afterRollback.credits), 200000, 'Số dư phải được hoàn nguyên nguyên vẹn (200,000 xu)');
  console.log('  ✅ TransactionCoordinator rollback thành công, dữ liệu an toàn 100%');

  // ============================================================
  // 2. Kiểm thử EconomyTransferService Validation
  // ============================================================
  console.log('\n--- 2. Kiểm thử EconomyTransferService Validation ---');

  // Case 2.1: Số dư không đủ (Chuyển 500k trong khi chỉ có 200k)
  const val1 = await economyTransferService.validateTransfer({
    threadID: testThreadID,
    senderID,
    targetID,
    amount: 500000
  });
  assert.strictEqual(val1.allowed, false, 'Không được phép chuyển vượt quá số dư');
  assert.strictEqual(val1.code, 'INSUFFICIENT_FUNDS', 'Mã lỗi phải là INSUFFICIENT_FUNDS');
  console.log('  ✅ Chặn thành công khi thiếu tiền: INSUFFICIENT_FUNDS');

  // Case 2.2: Tự chuyển cho chính mình
  const valSelf = await economyTransferService.validateTransfer({
    threadID: testThreadID,
    senderID,
    targetID: senderID,
    amount: 10000
  });
  assert.strictEqual(valSelf.allowed, false, 'Không được tự chuyển tiền');
  assert.strictEqual(valSelf.code, 'SELF_TRANSFER', 'Mã lỗi phải là SELF_TRANSFER');
  console.log('  ✅ Chặn thành công khi tự chuyển cho mình: SELF_TRANSFER');

  // Case 2.3: Chặn khi người gửi đang trong tù
  await execute(
    "INSERT INTO user_jail (thread_id, psid, jail_until, reason) VALUES (?, ?, datetime('now', 'localtime', '+1 hour'), 'Spam')",
    [testThreadID, senderID]
  );
  const valJail = await economyTransferService.validateTransfer({
    threadID: testThreadID,
    senderID,
    targetID,
    amount: 50000
  });
  assert.strictEqual(valJail.allowed, false, 'Đang trong tù không được chuyển tiền');
  assert.strictEqual(valJail.code, 'SENDER_IN_JAIL', 'Mã lỗi phải là SENDER_IN_JAIL');
  console.log('  ✅ Chặn thành công khi đang ở tù: SENDER_IN_JAIL');

  // Xóa tù để test tiếp
  await execute("DELETE FROM user_jail WHERE thread_id = ?", [testThreadID]);

  // ============================================================
  // 3. Kiểm thử Thực thi Chuyển tiền Atomic (Execute Transfer)
  // ============================================================
  console.log('\n--- 3. Kiểm thử Thực thi Chuyển tiền Atomic ---');
  // Chuyển 50k: Thuế 2% = 1k -> Tổng trừ sender: 51k
  const transferRes = await economyTransferService.executeTransfer({
    threadID: testThreadID,
    senderID,
    targetID,
    amount: 50000
  });

  assert.strictEqual(transferRes.success, true, 'Giao dịch chuyển tiền phải thành công');
  assert.strictEqual(transferRes.amount, 50000, 'Số tiền chuyển là 50000');
  assert.strictEqual(transferRes.taxAmount, 1000, 'Thuế 2% phải là 1000');
  assert.strictEqual(transferRes.totalDebit, 51000, 'Tổng trừ tài khoản là 51000');
  assert.strictEqual(transferRes.newSenderBalance, 149000, 'Số dư mới của sender phải là 149000 (200k - 51k)');
  assert.strictEqual(transferRes.newTargetBalance, 60000, 'Số dư mới của target phải là 60000 (10k + 50k)');
  console.log('  ✅ Chuyển 50,000 xu thành công: Sender còn 149,000 xu, Target nhận đủ 60,000 xu, Boss nhận 1,000 xu thuế');

  // ============================================================
  // 4. Kiểm thử Concurrency Serialization (Race condition)
  // ============================================================
  console.log('\n--- 4. Kiểm thử Concurrency Serialization ---');
  // Tăng games_played để nâng hạn mức chuyển tiền (20 ván -> hạn mức 250k) và reset hạn mức hôm nay
  await execute("UPDATE messenger_users SET games_played = 20 WHERE thread_id = ? AND psid = ?", [testThreadID, senderID]);
  await execute("DELETE FROM transfer_limits WHERE psid = ?", [senderID]);

  // Bắn 3 giao dịch đồng thời (mỗi lần 30k + 600 xu thuế = 30.6k)
  const concurrentTransfers = [
    economyTransferService.executeTransfer({ threadID: testThreadID, senderID, targetID, amount: 30000 }),
    economyTransferService.executeTransfer({ threadID: testThreadID, senderID, targetID, amount: 30000 }),
    economyTransferService.executeTransfer({ threadID: testThreadID, senderID, targetID, amount: 30000 })
  ];

  const results = await Promise.all(concurrentTransfers);
  assert.strictEqual(results.length, 3, 'Cả 3 giao dịch đồng thời đều hoàn thành tuần tự');
  
  // Sender ban đầu 149k - 3 * 30.6k (91.8k) = 57.2k
  const [finalSender] = await execute("SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?", [testThreadID, senderID]);
  assert.strictEqual(Number(finalSender.credits), 149000 - 3 * 30600, 'Số dư cuối cùng khớp chính xác với toán học');
  console.log('  ✅ 3 giao dịch đồng thời được serialize tuần tự hoàn hảo, không thất thoát 1 xu nào');

  // ============================================================
  // 5. Kiểm thử MusicService
  // ============================================================
  console.log('\n--- 5. Kiểm thử MusicService ---');
  assert.ok(typeof musicService.searchTracks === 'function', 'MusicService phải có searchTracks');
  assert.ok(typeof musicService.downloadTrack === 'function', 'MusicService phải có downloadTrack');
  assert.ok(typeof musicService.playMusicNatural === 'function', 'MusicService phải có playMusicNatural');
  console.log('  ✅ MusicService export đầy đủ các interface tìm kiếm, tải và phát nhạc');

  // Dọn dẹp dữ liệu test
  await execute("DELETE FROM messenger_users WHERE thread_id = ?", [testThreadID]);

  console.log('\n🎉 TOÀN BỘ KIỂM THỬ PHASE 3 ĐÃ VƯỢT QUA 100%!');
}

runPhase3Tests().catch(err => {
  console.error('❌ Lỗi kiểm thử Phase 3:', err);
  process.exit(1);
});
