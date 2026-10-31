const assert = require('assert');
const path = require('path');
const { PolicyEngine } = require('../../agent/policy/PolicyEngine');
const toolRegistry = require('../../agent/tools/ToolRegistry');
const { execute } = require(path.resolve(__dirname, '../../../modules/utils/database'));

async function runPhase5Tests() {
  console.log('🧪 BẮT ĐẦU KIỂM THỬ TỰ ĐỘNG: PHASE 5 — TOOL REGISTRY & POLICY\n');

  const testThreadID = 'test_thread_p5';
  const senderID = 'test_sender_p5';
  const targetID = 'test_target_p5';

  // Chuẩn bị dữ liệu trong SQLite
  await execute('DELETE FROM messenger_users WHERE thread_id = ?', [testThreadID]);
  await execute(
    "INSERT INTO messenger_users (thread_id, psid, name, credits, level, energy) VALUES (?, ?, 'Alice Test', 150000, 2, 90)",
    [testThreadID, senderID]
  );
  await execute(
    "INSERT INTO messenger_users (thread_id, psid, name, credits, level, energy) VALUES (?, ?, 'Bob Nam', 20000, 1, 100)",
    [testThreadID, targetID]
  );
  await execute(
    "INSERT OR REPLACE INTO thread_info_cache (thread_id, thread_name, is_group, admin_ids, updated_at) VALUES (?, 'Test Box P5', 1, ?, ?)",
    [testThreadID, JSON.stringify([{ id: senderID }]), Date.now()]
  );

  // ============================================================
  // 1. Kiểm thử PolicyEngine Security & Validation
  // ============================================================
  console.log('--- 1. Kiểm thử PolicyEngine Security & Validation ---');

  // 1.1 Chặn công cụ nguy hiểm tuyệt đối
  const bannedEval = await PolicyEngine.evaluateToolCall({
    tool: { name: 'eval' },
    threadID: testThreadID,
    senderID
  });
  assert.strictEqual(bannedEval.allowed, false, 'Công cụ eval phải bị chặn tuyệt đối');
  console.log('  ✅ Chặn thành công tool bị cấm tuyệt đối (eval):', bannedEval.reason);

  const bannedShell = await PolicyEngine.evaluateToolCall({
    tool: { name: 'shell' },
    threadID: testThreadID,
    senderID
  });
  assert.strictEqual(bannedShell.allowed, false, 'Công cụ shell phải bị chặn tuyệt đối');
  console.log('  ✅ Chặn thành công tool bị cấm tuyệt đối (shell):', bannedShell.reason);

  // 1.2 Schema validation
  const schema = {
    type: 'object',
    properties: {
      amount: { type: 'number' },
      recipient: { type: 'string' }
    },
    required: ['amount', 'recipient']
  };

  const validArgs = PolicyEngine.validateArgs(schema, { amount: 50000, recipient: 'Bob' });
  assert.strictEqual(validArgs.valid, true, 'Tham số hợp lệ phải pass validation');

  const missingArgs = PolicyEngine.validateArgs(schema, { recipient: 'Bob' });
  assert.strictEqual(missingArgs.valid, false, 'Thiếu tham số bắt buộc phải fail');
  assert.ok(missingArgs.error.includes('amount'), 'Thông báo lỗi phải nhắc tới amount');
  console.log('  ✅ Schema validation phát hiện thiếu tham số bắt buộc');

  const wrongTypeArgs = PolicyEngine.validateArgs(schema, { amount: 'không phải số', recipient: 'Bob' });
  assert.strictEqual(wrongTypeArgs.valid, false, 'Sai kiểu dữ liệu phải fail');
  console.log('  ✅ Schema validation phát hiện sai kiểu dữ liệu');

  // ============================================================
  // 2. Kiểm thử ToolRegistry - Low Risk Tools
  // ============================================================
  console.log('\n--- 2. Kiểm thử ToolRegistry - Low Risk Tools ---');
  const mockApi = {
    getThreadInfo: (tid, cb) => {
      const info = { adminIDs: [{ id: senderID }] };
      if (typeof cb === 'function') cb(null, info);
      return Promise.resolve(info);
    },
    sendMessage: (msg, tid, cb) => {
      const info = { messageID: `bot_conf_msg_${Date.now()}` };
      if (typeof cb === 'function') cb(null, info);
      return Promise.resolve(info);
    }
  };

  // 2.1 check_balance
  const balResult = await toolRegistry.executeTool({
    name: 'check_balance',
    args: {},
    threadID: testThreadID,
    senderID,
    api: mockApi
  });
  assert.strictEqual(balResult.success, true, 'check_balance phải thành công');
  assert.strictEqual(balResult.credits, 150000, 'Số dư phải là 150000');
  assert.strictEqual(balResult.level, 2, 'Cấp độ phải là 2');
  console.log('  ✅ Tool check_balance thực thi thành công: 150,000 xu');

  // 2.2 search_user
  const searchResult = await toolRegistry.executeTool({
    name: 'search_user',
    args: { query: 'Nam' },
    threadID: testThreadID,
    senderID,
    api: mockApi
  });
  assert.strictEqual(searchResult.success, true, 'search_user phải thành công');
  assert.ok(searchResult.matches.length > 0, 'Phải tìm thấy ít nhất 1 thành viên');
  assert.strictEqual(searchResult.matches[0].name, 'Bob Nam', 'Tên thành viên tìm thấy phải là Bob Nam');
  assert.strictEqual(searchResult.matches[0].psid, targetID, 'UID tìm thấy phải khớp');
  console.log('  ✅ Tool search_user tìm thấy người dùng Bob Nam (UID: ' + targetID + ')');

  // 2.3 remember_memory
  const memResult = await toolRegistry.executeTool({
    name: 'remember_memory',
    args: { fact: 'Người dùng thích màu xanh lá cây' },
    threadID: testThreadID,
    senderID,
    api: mockApi
  });
  assert.strictEqual(memResult.success, true, 'remember_memory phải thành công');
  assert.strictEqual(memResult.remembered, true, 'remembered phải là true');
  console.log('  ✅ Tool remember_memory ghi nhớ sở thích thành công');

  // ============================================================
  // 3. Kiểm thử ToolRegistry - High Risk Tool (transfer_money)
  // ============================================================
  console.log('\n--- 3. Kiểm thử ToolRegistry - High Risk Tool (transfer_money) ---');

  const transferToolResult = await toolRegistry.executeTool({
    name: 'transfer_money',
    args: { recipient: 'Bob Nam', amount: 50000 },
    threadID: testThreadID,
    senderID,
    api: mockApi
  });

  assert.strictEqual(transferToolResult.success, true, 'Tool transfer_money phải xử lý thành công');
  assert.strictEqual(transferToolResult.status, 'PENDING_CONFIRMATION', 'Trạng thái phải là PENDING_CONFIRMATION');
  assert.ok(transferToolResult.confirmId, 'Phải trả về confirmId');

  // Đảm bảo tiền CHƯA bị trừ khi chưa có xác nhận từ người dùng!
  const [senderCheck] = await execute('SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?', [testThreadID, senderID]);
  assert.strictEqual(Number(senderCheck.credits), 150000, 'Số dư người gửi vẫn phải là 150,000 xu nguyên vẹn khi chưa confirm!');
  console.log('  ✅ Tool transfer_money kích hoạt confirmation prompt, số dư được bảo toàn 100% khi chưa có xác nhận!');

  // Dọn dẹp dữ liệu
  await execute('DELETE FROM messenger_users WHERE thread_id = ?', [testThreadID]);

  console.log('\n🎉 TOÀN BỘ KIỂM THỬ PHASE 5 ĐÃ VƯỢT QUA 100%!');
}

runPhase5Tests().catch(err => {
  console.error('❌ Lỗi kiểm thử Phase 5:', err);
  process.exit(1);
});
