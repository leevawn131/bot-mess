const assert = require('assert');
const path = require('path');
const toolRegistry = require(path.resolve(__dirname, '../../agent/tools/ToolRegistry'));
const confirmationManager = require(path.resolve(__dirname, '../../agent/ConfirmationManager'));
const { execute } = require(path.resolve(__dirname, '../../../modules/utils/database'));

async function testKickMember() {
  console.log('🧪 Bắt đầu kiểm thử tính năng kick_member (SEC-05: 2-Step Confirmation & Bảo toàn Ví/Nợ)...');

  const mockThreadID = '844251878447999';
  const mockAdminID = '100011122233344';
  const mockMemberID = '100022233344455';
  const mockGroupAdminTargetID = '100033344455566';
  const mockBotID = '100099988877766';
  const mockStrangerID = '100044455566677';

  // 1. Chuẩn bị dữ liệu mẫu trong SQLite thread_info_cache, messenger_users, bank_accounts, bank_loans
  await execute('DELETE FROM thread_info_cache WHERE thread_id = ?', [mockThreadID]);
  await execute('DELETE FROM messenger_users WHERE thread_id = ?', [mockThreadID]);
  await execute('DELETE FROM bank_accounts WHERE thread_id = ?', [mockThreadID]);
  await execute('DELETE FROM bank_loans WHERE thread_id = ?', [mockThreadID]);
  await execute('DELETE FROM pending_confirmations WHERE thread_id = ?', [mockThreadID]);

  await execute(
    'INSERT INTO thread_info_cache (thread_id, thread_name, is_group, admin_ids) VALUES (?, ?, ?, ?)',
    [
      mockThreadID,
      'Nhóm Test Kick',
      1,
      JSON.stringify([{ id: mockAdminID }, { id: mockBotID }, { id: mockGroupAdminTargetID }])
    ]
  );

  await execute(
    'INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, ?, ?)',
    [mockThreadID, mockMemberID, 'Nguyễn Văn Bị Kick', 250000]
  );
  await execute(
    'INSERT INTO bank_accounts (thread_id, psid, balance, last_bank_check, last_deposit) VALUES (?, ?, ?, ?, ?)',
    [mockThreadID, mockMemberID, 500000, new Date(), new Date()]
  );
  await execute(
    'INSERT INTO bank_loans (thread_id, psid, principal, interest_rate, taken_at, last_loan_check, due_days, is_overdue) VALUES (?, ?, ?, ?, ?, ?, ?, 0)',
    [mockThreadID, mockMemberID, 100000, 0.075, new Date(), new Date(), 7]
  );
  await execute(
    'INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, ?, ?)',
    [mockThreadID, mockGroupAdminTargetID, 'Trần QTV Cấp Cao', 50000]
  );

  let kickedUsers = [];
  let sentPrompts = [];
  const mockApi = {
    getCurrentUserID: () => mockBotID,
    sendMessage: (msg, tid, cb, replyTo) => {
      const info = { messageID: `bot_kick_conf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, body: msg };
      sentPrompts.push(info);
      if (typeof cb === 'function') cb(null, info);
      return Promise.resolve(info);
    },
    removeUserFromGroup: (uid, tid, callback) => {
      kickedUsers.push({ uid, tid });
      if (typeof callback === 'function') callback(null);
    }
  };

  try {
    // Case 1: Người lạ (không phải QTV) yêu cầu kick -> Bị từ chối ngay lập tức
    console.log('--- Test Case 1: Người lạ không có quyền QTV ---');
    const res1 = await toolRegistry.executeTool({
      name: 'kick_member',
      threadID: mockThreadID,
      senderID: mockStrangerID,
      api: mockApi,
      botID: mockBotID,
      args: { target: mockMemberID }
    });
    assert.strictEqual(res1.success, false);
    assert.ok(res1.error.includes('quyền') || res1.error.includes('Quản trị viên'), `Thông báo lỗi quyền: ${res1.error}`);
    console.log('✅ Chặn người lạ thành công:', res1.error);

    // Case 2: QTV yêu cầu kick thành viên QTV khác -> Bị từ chối bảo vệ QTV
    console.log('--- Test Case 2: QTV yêu cầu kick QTV khác ---');
    const res2 = await toolRegistry.executeTool({
      name: 'kick_member',
      threadID: mockThreadID,
      senderID: mockAdminID,
      api: mockApi,
      botID: mockBotID,
      args: { target: mockGroupAdminTargetID }
    });
    assert.strictEqual(res2.success, false);
    assert.ok(res2.error.includes('Quản trị viên'), `Thông báo lỗi bảo vệ QTV: ${res2.error}`);
    console.log('✅ Bảo vệ QTV nhóm thành công:', res2.error);

    // Case 3: QTV yêu cầu kick chính mình -> Bị từ chối
    console.log('--- Test Case 3: Tự kick chính mình ---');
    const res3 = await toolRegistry.executeTool({
      name: 'kick_member',
      threadID: mockThreadID,
      senderID: mockAdminID,
      api: mockApi,
      botID: mockBotID,
      args: { target: mockAdminID }
    });
    assert.strictEqual(res3.success, false);
    assert.ok(res3.error.includes('chính mình'), `Thông báo lỗi tự kick: ${res3.error}`);
    console.log('✅ Chặn tự kick thành công:', res3.error);

    // Case 4: QTV yêu cầu kick bot -> Bị từ chối
    console.log('--- Test Case 4: Kick bot ---');
    const res4 = await toolRegistry.executeTool({
      name: 'kick_member',
      threadID: mockThreadID,
      senderID: mockAdminID,
      api: mockApi,
      botID: mockBotID,
      args: { target: mockBotID }
    });
    assert.strictEqual(res4.success, false);
    assert.ok(res4.error.includes('chính mình'), `Thông báo lỗi kick bot: ${res4.error}`);
    console.log('✅ Chặn kick bot thành công:', res4.error);

    // Case 5: QTV yêu cầu kick thành viên thường -> Phải gửi xác nhận 2 bước (PENDING_CONFIRMATION) trước khi kick
    console.log('--- Test Case 5: QTV kick thành viên thường (2-Step Confirmation) ---');
    sentPrompts.length = 0;
    const resultName = await toolRegistry.executeTool({
      name: 'kick_member',
      threadID: mockThreadID,
      senderID: mockAdminID,
      api: mockApi,
      botID: mockBotID,
      args: { target: 'Nguyễn Văn Bị Kick', reason: 'Spam link rác' }
    });
    assert.strictEqual(resultName.success, true);
    assert.strictEqual(resultName.requiresConfirmation, true);
    assert.strictEqual(resultName.status, 'PENDING_CONFIRMATION');
    assert.strictEqual(kickedUsers.length, 0, 'Chưa được kick trước khi QTV bấm xác nhận!');
    assert.strictEqual(sentPrompts.length, 1, 'Phải gửi tin nhắn yêu cầu xác nhận');

    // QTV Reply "Đồng ý" vào tin nhắn xác nhận
    const confirmReply = await confirmationManager.handleReply({
      api: mockApi,
      event: {
        type: 'message_reply',
        threadID: mockThreadID,
        senderID: mockAdminID,
        messageID: 'qtv_confirm_msg_1',
        body: 'Đồng ý',
        messageReply: { messageID: sentPrompts[0].messageID, senderID: mockBotID }
      }
    });
    assert.strictEqual(confirmReply.handled, true);
    assert.strictEqual(confirmReply.success, true);
    assert.strictEqual(kickedUsers.length, 1);
    assert.strictEqual(kickedUsers[0].uid, mockMemberID);
    console.log('✅ Xác nhận 2 bước và thực thi kick thành công!');

    // Case 6: [SEC-05] Kiểm tra bảo toàn 100% ví tiền, tiền gửi ngân hàng và khoản nợ vay sau khi bị kick
    const userCheck = await execute(
      'SELECT psid, credits FROM messenger_users WHERE thread_id = ? AND psid = ?',
      [mockThreadID, mockMemberID]
    );
    const bankCheck = await execute(
      'SELECT balance FROM bank_accounts WHERE thread_id = ? AND psid = ?',
      [mockThreadID, mockMemberID]
    );
    const loanCheck = await execute(
      'SELECT principal FROM bank_loans WHERE thread_id = ? AND psid = ?',
      [mockThreadID, mockMemberID]
    );
    assert.strictEqual(userCheck.length, 1, 'Không được xóa bản ghi ví messenger_users khi kick');
    assert.strictEqual(Number(userCheck[0].credits), 250000, 'Số dư ví 250k phải được giữ nguyên');
    assert.strictEqual(Number(bankCheck[0].balance), 500000, 'Số dư ngân hàng 500k phải được giữ nguyên');
    assert.strictEqual(Number(loanCheck[0].principal), 100000, 'Khoản nợ vay 100k phải được giữ nguyên, không bị xóa nợ');
    console.log('✅ Bảo toàn 100% ví tiền, sổ tiết kiệm và khoản nợ vay khi kick thành viên!');
  } finally {
    await execute('DELETE FROM thread_info_cache WHERE thread_id = ?', [mockThreadID]);
    await execute('DELETE FROM messenger_users WHERE thread_id = ?', [mockThreadID]);
    await execute('DELETE FROM bank_accounts WHERE thread_id = ?', [mockThreadID]);
    await execute('DELETE FROM bank_loans WHERE thread_id = ?', [mockThreadID]);
    await execute('DELETE FROM pending_confirmations WHERE thread_id = ?', [mockThreadID]);
  }

  console.log('🎉 TẤT CẢ CÁC TRƯỜNG HỢP KIỂM THỬ KICK_MEMBER (SEC-05) ĐỀU ĐẠT CHUẨN 100%!');
}

testKickMember()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Lỗi kiểm thử:', err);
    process.exit(1);
  });
