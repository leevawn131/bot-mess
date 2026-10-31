const assert = require('assert');
const path = require('path');
const toolRegistry = require('../../agent/tools/ToolRegistry');
const confirmationManager = require('../../agent/ConfirmationManager');
const { execute } = require(path.resolve(__dirname, '../../../modules/utils/database'));

async function runTests() {
  console.log('🧪 BẮT ĐẦU KIỂM THỬ: PHASE 13 — VIETNAMESE TRANSFER SMART MATCH & 50K PARSING\n');

  const threadID = 'thread_phase13_test_isolate';
  const senderID = 'user_sender_phase13_test';
  const vietID = 'user_viet_phase13_test';
  const botID = '100054150197536';

  // Khởi tạo người dùng test trong thread test biệt lập
  await execute('DELETE FROM messenger_users WHERE thread_id = ?', [threadID]);
  await execute('INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, ?, ?)', [threadID, senderID, 'Lê Văn Test', 500000]);
  await execute('INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, ?, ?)', [threadID, vietID, 'Phan Trọng Việt', 10000]);
  await execute(
    "INSERT OR REPLACE INTO thread_info_cache (thread_id, thread_name, is_group, admin_ids, updated_at) VALUES (?, 'Box Test Phase 13', 1, ?, ?)",
    [threadID, JSON.stringify([{ id: senderID }]), Date.now()]
  );
  await execute(
    "INSERT OR REPLACE INTO rented_groups (thread_id, expire_date) VALUES (?, datetime('now', '+30 days'))",
    [threadID]
  );

  // 1. Kiểm thử tìm kiếm người dùng (search_user) với tiếng Việt có dấu và không dấu
  console.log('--- 1. Kiểm thử search_user ---');
  const searchResult1 = await toolRegistry.executeTool({
    name: 'search_user',
    args: { query: 'Việt' },
    threadID,
    senderID,
    botID
  });
  assert.strictEqual(searchResult1.success, true, 'search_user phải thành công');
  assert.ok(searchResult1.matches.some(m => m.name.includes('Phan Trọng Việt')), 'Phải tìm thấy Phan Trọng Việt khi tìm có dấu');
  console.log('  ✅ search_user tìm chính xác "Việt" ->', searchResult1.matches.map(m => m.name));

  const searchResult2 = await toolRegistry.executeTool({
    name: 'search_user',
    args: { query: 'viet' },
    threadID,
    senderID,
    botID
  });
  assert.strictEqual(searchResult2.success, true, 'search_user không dấu phải thành công');
  assert.ok(searchResult2.matches.some(m => m.name.includes('Phan Trọng Việt')), 'Phải tìm thấy Phan Trọng Việt khi tìm không dấu');
  console.log('  ✅ search_user tìm chính xác không dấu "viet" ->', searchResult2.matches.map(m => m.name));

  // 2. Kiểm thử transfer_money với recipient = "Việt", amount = "50k"
  console.log('\n--- 2. Kiểm thử transfer_money với "chuyển cho Việt 50k" ---');

  // Dọn dẹp bản ghi cũ nếu có
  await execute('DELETE FROM pending_confirmations WHERE thread_id = ? AND user_id = ?', [threadID, senderID]);

  const uniqueMsgId = `bot_msg_conf_${Date.now()}`;
  let mockSentMessage = null;
  const mockApi = {
    sendMessage: (msg, tid, cb, replyTo) => {
      mockSentMessage = { msg, tid, replyTo };
      if (typeof cb === 'function') cb(null, { messageID: uniqueMsgId });
      return Promise.resolve({ messageID: uniqueMsgId });
    }
  };

  const transferRes = await toolRegistry.executeTool({
    name: 'transfer_money',
    args: { recipient: 'cho Việt', amount: '50k' },
    threadID,
    senderID,
    api: mockApi,
    event: { messageID: 'mid_user_trans_test' },
    botID
  });

  assert.strictEqual(transferRes.success, true, 'transfer_money phải thành công tạo prompt');
  assert.strictEqual(transferRes.status, 'PENDING_CONFIRMATION', 'Phải ở trạng thái chờ xác nhận');
  assert.ok(transferRes.confirmId, 'Phải có confirmId');
  assert.ok(mockSentMessage, 'Phải gửi tin nhắn xác nhận');
  assert.ok(mockSentMessage.msg.includes('Phan Trọng Việt'), 'Tin xác nhận phải có tên Phan Trọng Việt');
  assert.ok(mockSentMessage.msg.includes('50.000'), 'Tin xác nhận phải có số tiền 50.000 xu');
  assert.ok(mockSentMessage.msg.includes(`UID: ${vietID}`), 'Tin xác nhận phải có đúng UID của Việt');
  console.log('  ✅ transfer_money tự động match "cho Việt" -> "Phan Trọng Việt" (UID: ' + vietID + ') và parse "50k" -> 50.000 xu');
  console.log('  ✅ Gửi tin xác nhận thành công:\n' + mockSentMessage.msg);

  // 3. Dọn dẹp bản ghi pending confirmation test
  await execute('DELETE FROM pending_confirmations WHERE thread_id = ? AND user_id = ?', [threadID, senderID]);
  await execute('DELETE FROM messenger_users WHERE thread_id = ?', [threadID]);
  await execute('DELETE FROM pending_confirmations WHERE thread_id = ? AND user_id = ?', [threadID, senderID]);

  console.log('\n🎉 TOÀN BỘ KIỂM THỬ PHASE 13 ĐÃ VƯỢT QUA 100%!');
  process.exit(0);
}

runTests().catch(err => {
  console.error('❌ Lỗi kiểm thử Phase 13:', err);
  process.exit(1);
});
