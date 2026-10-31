const assert = require('assert');
const path = require('path');
const toolRegistry = require(path.resolve(__dirname, '../../agent/tools/ToolRegistry'));
const { execute } = require(path.resolve(__dirname, '../../../modules/utils/database'));

async function testKickMember() {
  console.log('🧪 Bắt đầu kiểm thử tính năng kick_member...');

  const mockThreadID = '844251878447999';
  const mockAdminID = '100011122233344';
  const mockMemberID = '100022233344455';
  const mockGroupAdminTargetID = '100033344455566';
  const mockBotID = '100099988877766';
  const mockStrangerID = '100044455566677';

  // 1. Chuẩn bị dữ liệu mẫu trong SQLite thread_info_cache & messenger_users
  await execute('DELETE FROM thread_info_cache WHERE thread_id = ?', [mockThreadID]);
  await execute('DELETE FROM messenger_users WHERE thread_id = ?', [mockThreadID]);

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
    'INSERT INTO messenger_users (thread_id, psid, name) VALUES (?, ?, ?)',
    [mockThreadID, mockMemberID, 'Nguyễn Văn Bị Kick']
  );
  await execute(
    'INSERT INTO messenger_users (thread_id, psid, name) VALUES (?, ?, ?)',
    [mockThreadID, mockGroupAdminTargetID, 'Trần QTV Cấp Cao']
  );

  let kickedUsers = [];
  const mockApi = {
    getCurrentUserID: () => mockBotID,
    removeUserFromGroup: (uid, tid, callback) => {
      kickedUsers.push({ uid, tid });
      callback(null);
    }
  };

  // Case 1: Người lạ (không phải QTV) yêu cầu kick -> Bị từ chối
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

  // Case 5: QTV yêu cầu kick thành viên thường bằng tên tiếng Việt -> Thành công
  console.log('--- Test Case 5: QTV kick thành viên thường bằng tên ---');
  const resultName = await toolRegistry.executeTool({
    name: 'kick_member',
    threadID: mockThreadID,
    senderID: mockAdminID,
    api: mockApi,
    botID: mockBotID,
    args: { target: 'Nguyễn Văn Bị Kick' }
  });
  assert.strictEqual(resultName.success, true);
  assert.strictEqual(resultName.targetID, mockMemberID);
  assert.strictEqual(kickedUsers.length, 1);
  assert.strictEqual(kickedUsers[0].uid, mockMemberID);
  console.log('✅ Kick bằng tên tiếng Việt thành công:', resultName.message);

  // Case 6: Kiểm tra cơ sở dữ liệu đã dọn dẹp user khỏi messenger_users
  const userCheck = await execute(
    'SELECT psid FROM messenger_users WHERE thread_id = ? AND psid = ?',
    [mockThreadID, mockMemberID]
  );
  assert.strictEqual(userCheck.length, 0, 'User phải bị xóa khỏi messenger_users');
  console.log('✅ Kiểm tra dọn dẹp database messenger_users thành công');

  // Dọn dẹp dữ liệu test
  await execute('DELETE FROM thread_info_cache WHERE thread_id = ?', [mockThreadID]);
  await execute('DELETE FROM messenger_users WHERE thread_id = ?', [mockThreadID]);

  console.log('🎉 TẤT CẢ CÁC TRƯỜNG HỢP KIỂM THỬ KICK_MEMBER ĐỀU ĐẠT CHUẨN 100%!');
}

testKickMember()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Lỗi kiểm thử:', err);
    process.exit(1);
  });
