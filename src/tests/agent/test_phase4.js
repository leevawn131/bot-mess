const assert = require('assert');
const path = require('path');
const socialDb = require(path.resolve(__dirname, '../../database/database'));
const contextBuilder = require('../../agent/context/ContextBuilder');
const memoryService = require('../../services/MemoryService');
const userRepo = require('../../repositories/UserRepository');

async function runPhase4Tests() {
  console.log('🧪 BẮT ĐẦU KIỂM THỬ TỰ ĐỘNG: PHASE 4 — CONTEXT & MEMORY ISOLATION\n');

  // 1. Khởi tạo database social_engine.sqlite
  console.log('--- 1. Khởi tạo Database Social Engine ---');
  if (!socialDb.db) {
    await socialDb.init();
  }
  console.log('  ✅ Database social_engine.sqlite đã được kết nối và tải schema');

  const botUID = 'bot_laya_test';
  const userA = 'user_alpha_101';
  const userB = 'user_beta_202';
  const testThread = 'thread_group_555';

  // Dọn dẹp dữ liệu cũ của user test
  await socialDb.run('DELETE FROM memories WHERE user_uid IN (?, ?)', [userA, userB]);
  await socialDb.run('DELETE FROM user_profiles WHERE user_uid IN (?, ?)', [userA, userB]);
  await socialDb.run('DELETE FROM conversation_history WHERE user_uid IN (?, ?)', [userA, userB]);

  // 2. Tạo User Profile riêng biệt
  console.log('\n--- 2. Kiểm thử User Profile ---');
  await userRepo.create({
    user_uid: userA,
    nickname: 'Nguyễn Văn A',
    language: 'vi'
  });
  await userRepo.create({
    user_uid: userB,
    nickname: 'Trần Thị B',
    language: 'vi'
  });

  const profileA = await userRepo.findByUserUid(userA);
  const profileB = await userRepo.findByUserUid(userB);
  assert.strictEqual(profileA.nickname, 'Nguyễn Văn A', 'Profile A phải đúng tên');
  assert.strictEqual(profileB.nickname, 'Trần Thị B', 'Profile B phải đúng tên');
  console.log('  ✅ Profile từng người dùng được lưu trữ và đọc riêng biệt');

  // 3. Kiểm thử Memory Isolation
  console.log('\n--- 3. Kiểm thử Memory Isolation ---');
  // User A lưu sở thích nhạc
  await memoryService.remember(userA, {
    content: 'Người dùng thích nghe nhạc Sơn Tùng MTP và rap Việt',
    type: 'Preference',
    tags: ['nhạc', 'sontung', 'rap'],
    importance: 0.9
  });

  // User B lưu sở thích ẩm thực
  await memoryService.remember(userB, {
    content: 'Người dùng thích ăn phở bò tái lăn Hà Nội',
    type: 'Preference',
    tags: ['ẩm thực', 'phở'],
    importance: 0.8
  });

  // Truy vấn context cho User A
  const contextA = await contextBuilder.buildContext({
    threadID: testThread,
    senderID: userA,
    botID: botUID,
    messageText: 'bật bài hát của Sơn Tùng'
  });

  assert.ok(contextA.systemPrompt.includes('Nguyễn Văn A'), 'Context A phải chứa tên Nguyễn Văn A');
  assert.ok(contextA.systemPrompt.includes('Sơn Tùng MTP'), 'Context A phải chứa ký ức về Sơn Tùng');
  assert.strictEqual(contextA.systemPrompt.includes('phở bò tái lăn'), false, 'Context A tuyệt đối KHÔNG ĐƯỢC chứa ký ức của User B');
  console.log('  ✅ Context User A được cô lập hoàn toàn, chỉ chứa ký ức của User A');

  // Truy vấn context cho User B
  const contextB = await contextBuilder.buildContext({
    threadID: testThread,
    senderID: userB,
    botID: botUID,
    messageText: 'gợi ý quán phở ngon'
  });

  assert.ok(contextB.systemPrompt.includes('Trần Thị B'), 'Context B phải chứa tên Trần Thị B');
  assert.ok(contextB.systemPrompt.includes('phở bò tái lăn'), 'Context B phải chứa ký ức về phở bò');
  assert.strictEqual(contextB.systemPrompt.includes('Sơn Tùng MTP'), false, 'Context B tuyệt đối KHÔNG ĐƯỢC chứa ký ức của User A');
  console.log('  ✅ Context User B được cô lập hoàn toàn, chỉ chứa ký ức của User B');

  // 4. Kiểm thử Short-term Conversation History
  console.log('\n--- 4. Kiểm thử Short-term Conversation History ---');
  await contextBuilder.recordConversation({
    botID: botUID,
    senderID: userA,
    role: 'user',
    content: 'Chào Laya nha!'
  });
  await contextBuilder.recordConversation({
    botID: botUID,
    senderID: userA,
    role: 'assistant',
    content: 'Chào bạn Nguyễn Văn A nha!'
  });

  const updatedContextA = await contextBuilder.buildContext({
    threadID: testThread,
    senderID: userA,
    botID: botUID,
    messageText: 'Hôm nay thế nào?'
  });

  assert.strictEqual(updatedContextA.history.length, 2, 'Lịch sử hội thoại phải có 2 lượt');
  assert.strictEqual(updatedContextA.history[0].role, 'user', 'Lượt 1 là user');
  assert.strictEqual(updatedContextA.history[0].content, 'Chào Laya nha!', 'Nội dung lượt 1 khớp');
  assert.strictEqual(updatedContextA.history[1].role, 'assistant', 'Lượt 2 là assistant');
  console.log('  ✅ Lưu và tải lịch sử hội thoại ngắn hạn (Short-term FIFO) thành công');

  console.log('\n🎉 TOÀN BỘ KIỂM THỬ PHASE 4 ĐÃ VƯỢT QUA 100%!');
}

runPhase4Tests().catch(err => {
  console.error('❌ Lỗi kiểm thử Phase 4:', err);
  process.exit(1);
});
