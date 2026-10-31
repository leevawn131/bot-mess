const assert = require('assert');
const path = require('path');
const aiRateLimiter = require('../../agent/limits/AIRateLimiter');
const MessagePacer = require('../../agent/queue/MessagePacer');
const { execute } = require(path.resolve(__dirname, '../../../modules/utils/database'));

async function runTests() {
  console.log('================================================================');
  console.log('🧪 BẮT ĐẦU KIỂM THỬ: 5-HOUR AI RATE LIMITER & OUTBOUND MESSAGE PACER');
  console.log('================================================================\n');

  await aiRateLimiter.initTable();

  const testThreadRegular = 'test_thread_reg_11';
  const testThreadVip = 'test_thread_vip_11';
  const testUser = 'test_user_rate_11';
  const adminUser = '100037351338722'; // Boss

  // Clean old test records
  await execute('DELETE FROM ai_user_rate_limits WHERE thread_id IN (?, ?)', [testThreadRegular, testThreadVip]);
  await execute('DELETE FROM rented_groups WHERE thread_id IN (?, ?)', [testThreadRegular, testThreadVip]);

  // Insert standard rental for regular thread
  await execute(
    "INSERT OR REPLACE INTO rented_groups (thread_id, expire_date, is_admin_rental) VALUES (?, datetime('now', '+30 days'), 0)",
    [testThreadRegular]
  );
  // Insert VIP rental (is_admin_rental = 1) for VIP thread
  await execute(
    "INSERT OR REPLACE INTO rented_groups (thread_id, expire_date, is_admin_rental) VALUES (?, datetime('now', '+30 days'), 1)",
    [testThreadVip]
  );

  // -------------------------------------------------------------
  // PHẦN 1: KIỂM THỬ AIRateLimiter
  // -------------------------------------------------------------
  console.log('--- 1. Kiểm thử AIRateLimiter (Hạn mức 5 giờ: 30 tin thường, 100 tin VIP) ---');

  // 1.1 Boss / Admin không giới hạn
  const adminCheck = await aiRateLimiter.checkAndConsume({
    threadID: testThreadRegular,
    senderID: adminUser,
    config: { adminIDs: [adminUser] },
    botID: '100088888888888'
  });
  assert.strictEqual(adminCheck.allowed, true, 'Admin phải được phép gửi tin');
  assert.strictEqual(adminCheck.limit, Infinity, 'Admin limit phải là Infinity');
  console.log('  ✅ 1.1: Admin Bot & Boss không bị giới hạn hạn mức (limit = Infinity)');

  // 1.2 Nhóm thường: Hạn mức chuẩn 30 tin / 5 giờ
  const regCheck1 = await aiRateLimiter.checkAndConsume({
    threadID: testThreadRegular,
    senderID: testUser,
    config: { adminIDs: [] },
    botID: '100088888888888'
  });
  assert.strictEqual(regCheck1.allowed, true, 'Lượt đầu tiên phải thành công');
  assert.strictEqual(regCheck1.limit, 30, 'Nhóm thường hạn mức phải là 30');
  assert.strictEqual(regCheck1.count, 1, 'Lượt đếm phải là 1');
  console.log('  ✅ 1.2: Nhóm thường nhận đúng hạn mức 30 tin nhắn / 5 giờ');

  // Giả lập tăng lên 30 tin
  await execute(
    'UPDATE ai_user_rate_limits SET count = 30 WHERE thread_id = ? AND user_id = ?',
    [testThreadRegular, testUser]
  );
  aiRateLimiter.memoryCache.delete(`${testThreadRegular}_${testUser}`);

  // Thử gửi tin thứ 31 -> Bị từ chối
  const regCheck31 = await aiRateLimiter.checkAndConsume({
    threadID: testThreadRegular,
    senderID: testUser,
    config: { adminIDs: [] },
    botID: '100088888888888'
  });
  assert.strictEqual(regCheck31.allowed, false, 'Tin thứ 31 trong nhóm thường phải bị từ chối');
  assert.strictEqual(regCheck31.limit, 30);
  assert.strictEqual(regCheck31.shouldWarn, true, 'Lần chạm trần đầu tiên phải phát cảnh báo');
  assert.ok(regCheck31.recoveryTimeStr.length > 0, 'Phải có chuỗi thời gian hồi phục');
  assert.ok(regCheck31.remainingTimeStr.length > 0, 'Phải có chuỗi thời gian còn lại');
  console.log(`  ✅ 1.3: Chặn thành công tin thứ 31, thông báo hồi phục lúc: ${regCheck31.recoveryTimeStr} (còn ${regCheck31.remainingTimeStr})`);

  // Thử gửi tiếp ngay sau đó -> Bị từ chối nhưng debounce cảnh báo để tránh spam
  const regCheckSpam = await aiRateLimiter.checkAndConsume({
    threadID: testThreadRegular,
    senderID: testUser,
    config: { adminIDs: [] },
    botID: '100088888888888'
  });
  assert.strictEqual(regCheckSpam.allowed, false);
  assert.strictEqual(regCheckSpam.shouldWarn, false, 'Debounce cảnh báo: Không gửi cảnh báo liên tục khi spam');
  console.log('  ✅ 1.4: Debounce thông báo hoạt động tốt (tránh bot spam cảnh báo khi user gõ liên tục)');

  // Rollback 1 lượt
  await aiRateLimiter.rollback({ threadID: testThreadRegular, senderID: testUser });
  const regCheckAfterRollback = await aiRateLimiter.checkAndConsume({
    threadID: testThreadRegular,
    senderID: testUser,
    config: { adminIDs: [] },
    botID: '100088888888888'
  });
  assert.strictEqual(regCheckAfterRollback.allowed, true, 'Sau rollback phải gửi được thêm 1 tin');
  console.log('  ✅ 1.5: Cơ chế hoàn lượt (rollback) khi bot lỗi hoạt động chính xác');

  // 1.3 Nhóm VIP: Hạn mức 100 tin / 5 giờ
  const vipCheck1 = await aiRateLimiter.checkAndConsume({
    threadID: testThreadVip,
    senderID: testUser,
    config: { adminIDs: [] },
    botID: '100088888888888'
  });
  assert.strictEqual(vipCheck1.allowed, true);
  assert.strictEqual(vipCheck1.isVip, true, 'Nhóm admin rental phải được nhận diện VIP');
  assert.strictEqual(vipCheck1.limit, 100, 'Hạn mức nhóm VIP phải là 100 tin');
  console.log('  ✅ 1.6: Nhóm VIP nhận đúng hạn mức 100 tin nhắn / 5 giờ');

  // -------------------------------------------------------------
  // PHẦN 2: KIỂM THỬ MessagePacer (Anti-Bay-Acc Outbound Pacer)
  // -------------------------------------------------------------
  console.log('\n--- 2. Kiểm thử MessagePacer (Điều phối tốc độ gửi tin nhắn) ---');

  const pacer = new MessagePacer({
    minIntervalMs: 50, // Rút ngắn cho unit test chạy nhanh
    jitterMs: 20,
    maxQueueSize: 10,
    maxAgeMs: 2000
  });

  const sendOrder = [];
  const mockApi = {
    sendTypingIndicator: (tid) => () => {}
  };

  const fakeOriginalSend = function (msg, tid, cb, mid) {
    sendOrder.push({ msg, tid, time: Date.now() });
    setTimeout(() => {
      cb(null, { messageID: `mid_${Date.now()}` });
    }, 10);
  };

  // Gửi đồng thời 5 tin nhắn vào 3 nhóm khác nhau
  const p1 = pacer.sendMessage({
    api: mockApi,
    originalSendFn: fakeOriginalSend,
    msg: { body: 'Msg 1', skipTyping: true },
    threadID: 'box_1'
  });
  const p2 = pacer.sendMessage({
    api: mockApi,
    originalSendFn: fakeOriginalSend,
    msg: { body: 'Msg 2', skipTyping: true },
    threadID: 'box_2'
  });
  const p3 = pacer.sendMessage({
    api: mockApi,
    originalSendFn: fakeOriginalSend,
    msg: { body: 'Msg 3', skipTyping: true },
    threadID: 'box_1'
  });
  const p4 = pacer.sendMessage({
    api: mockApi,
    originalSendFn: fakeOriginalSend,
    msg: { body: 'Msg 4', skipTyping: true },
    threadID: 'box_3'
  });
  const p5 = pacer.sendMessage({
    api: mockApi,
    originalSendFn: fakeOriginalSend,
    msg: { body: 'Msg 5', skipTyping: true },
    threadID: 'box_2'
  });

  await Promise.all([p1, p2, p3, p4, p5]);

  assert.strictEqual(sendOrder.length, 5, 'Phải gửi đủ 5 tin nhắn');
  assert.strictEqual(sendOrder[0].msg.body, 'Msg 1');
  assert.strictEqual(sendOrder[1].msg.body, 'Msg 2');
  assert.strictEqual(sendOrder[2].msg.body, 'Msg 3');
  assert.strictEqual(sendOrder[3].msg.body, 'Msg 4');
  assert.strictEqual(sendOrder[4].msg.body, 'Msg 5');

  // Kiểm tra khoảng cách thời gian giữa các lần gửi liên tiếp (được giãn cách an toàn)
  for (let i = 1; i < sendOrder.length; i++) {
    const diff = sendOrder[i].time - sendOrder[i - 1].time;
    assert.ok(diff >= 45, `Khoảng cách giữa tin ${i} và ${i + 1} phải >= 45ms (thực tế: ${diff}ms)`);
  }
  console.log('  ✅ 2.1: 5 tin nhắn gửi đồng thời từ nhiều nhóm được xếp hàng và giãn cách tuần tự thành công');

  // Kiểm tra callback style compatibility
  let callbackFired = false;
  await new Promise((done) => {
    pacer.sendMessage({
      api: mockApi,
      originalSendFn: fakeOriginalSend,
      msg: { body: 'Callback test', skipTyping: true },
      threadID: 'box_cb',
      callback: (err, res) => {
        assert.ifError(err);
        assert.ok(res.messageID);
        callbackFired = true;
        done();
      }
    });
  });
  assert.strictEqual(callbackFired, true, 'Callback phải được gọi chính xác');
  console.log('  ✅ 2.2: Callback style và Promise style tương thích 100%');

  // Clean test tables
  await execute('DELETE FROM ai_user_rate_limits WHERE thread_id IN (?, ?)', [testThreadRegular, testThreadVip]);
  await execute('DELETE FROM rented_groups WHERE thread_id IN (?, ?)', [testThreadRegular, testThreadVip]);

  console.log('\n================================================================');
  console.log('🎉 TOÀN BỘ KIỂM THỬ RATE LIMITER & MESSAGE PACER ĐÃ VƯỢT QUA 100%!');
  console.log('================================================================');
}

runTests().catch(err => {
  console.error('❌ Kiểm thử thất bại:', err);
  process.exit(1);
});
