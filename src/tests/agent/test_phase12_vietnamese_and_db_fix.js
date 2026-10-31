const assert = require('assert');
const path = require('path');
const socialDb = require(path.resolve(__dirname, '../../database/database'));
const contextBuilder = require(path.resolve(__dirname, '../../agent/context/ContextBuilder'));
const userRepo = require(path.resolve(__dirname, '../../repositories/UserRepository'));
const conversationRepo = require(path.resolve(__dirname, '../../repositories/ConversationRepository'));
const AgentEngine = require(path.resolve(__dirname, '../../agent/AgentEngine'));
const { initAgentTables } = require(path.resolve(__dirname, '../../agent/database/initAgentTables'));

async function runTests() {
  console.log('🧪 BẮT ĐẦU KIỂM THỬ: PHASE 12 — VIETNAMESE LANGUAGE & DB LAZY AUTO-INIT\n');

  // 1. Kiểm thử initAgentTables khởi tạo đầy đủ cả Agent DB lẫn Social DB
  console.log('--- 1. Kiểm thử initAgentTables ---');
  await initAgentTables();
  assert.ok(socialDb.db, 'socialDb phải được khởi tạo thành công');
  console.log('  ✅ initAgentTables đã tự động kích hoạt socialDb.ensureInit');

  // 2. Kiểm thử Lazy Auto-Init khi database bị đóng hoặc chưa gọi init() thủ công
  console.log('\n--- 2. Kiểm thử Lazy Auto-Init của socialDb ---');
  await socialDb.close();
  assert.strictEqual(socialDb.db, null, 'socialDb.db phải là null sau khi close');

  // Gọi trực tiếp userRepo mà không gọi socialDb.init()
  const testUID = 'test_user_lang_999';
  const profile = await userRepo.findByUserUid(testUID);
  assert.strictEqual(profile, null, 'Query phải thực thi thành công trả về null khi chưa có record');
  assert.ok(socialDb.db, 'socialDb phải tự động mở kết nối qua ensureInit()');
  console.log('  ✅ socialDb tự động kết nối và tải schema khi có query đầu tiên (Lazy Init)');

  // 3. Kiểm thử ContextBuilder hoạt động trơn tru không có lỗi null get/all
  console.log('\n--- 3. Kiểm thử ContextBuilder ---');
  const ctx = await contextBuilder.buildContext({
    threadID: 'test_thread_lang',
    senderID: testUID,
    botID: 'bot_test_uid',
    messageText: 'hi'
  });
  assert.ok(ctx, 'Context phải được xây dựng thành công');
  assert.ok(ctx.systemPrompt.includes('100%'), 'System prompt phải có quy tắc 100% tiếng Việt');
  assert.strictEqual(ctx.characterName, 'Laya', 'Tên nhân vật phải là Laya');
  console.log('  ✅ ContextBuilder hoàn thành xuất sắc mà không bắn ra bất kỳ warning null get/all nào');

  // 4. Kiểm thử ghi nhận lịch sử hội thoại
  console.log('\n--- 4. Kiểm thử lưu trữ Conversation History ---');
  await contextBuilder.recordConversation({
    botID: 'bot_test_uid',
    senderID: testUID,
    role: 'user',
    content: 'hi'
  });
  await contextBuilder.recordConversation({
    botID: 'bot_test_uid',
    senderID: testUID,
    role: 'assistant',
    content: 'Chào bạn nha! Mình có thể giúp gì cho bạn nè?'
  });
  const recentHistory = await conversationRepo.getRecentHistory('bot_test_uid', testUID, 5);
  assert.strictEqual(recentHistory.length, 2, 'Lịch sử phải có đúng 2 lượt chat');
  console.log('  ✅ Ghi nhận lịch sử hội thoại vào SQLite an toàn không văng lỗi run');

  // 5. Kiểm thử phòng thủ ngôn ngữ 100% tiếng Việt của AgentEngine
  console.log('\n--- 5. Kiểm thử phòng thủ 100% Tiếng Việt trong AgentEngine ---');
  const engine = new AgentEngine();

  // Test sanitizeOutputText với các câu chào tiếng Anh mặc định của LLM
  const englishSamples = [
    'Hey! How can I help you today?',
    'Hello! How can I assist you?',
    'Hi! What can I do for you today?',
    'Good morning! How can I help you?',
    'hi',
    'Hello!'
  ];

  for (const sample of englishSamples) {
    const cleaned = engine.sanitizeOutputText(sample);
    assert.strictEqual(cleaned, 'Chào bạn nha! Mình có thể giúp gì cho bạn nè?', `Mẫu "${sample}" phải được chuyển đổi thành tiếng Việt`);
  }
  console.log('  ✅ Toàn bộ câu chào tiếng Anh mặc định của LLM đều bị chặn và chuyển sang tiếng Việt');

  // Giữ nguyên câu tiếng Việt tự nhiên
  const viSample = 'Chào bạn nhé, hôm nay bạn có khỏe không?';
  assert.strictEqual(engine.sanitizeOutputText(viSample), viSample, 'Câu tiếng Việt hợp lệ phải được giữ nguyên');
  console.log('  ✅ Câu trả lời tiếng Việt chuẩn được giữ nguyên vẹn 100%');

  // Dọn dẹp dữ liệu test
  await socialDb.run('DELETE FROM conversation_history WHERE user_uid = ?', [testUID]);
  await socialDb.run('DELETE FROM user_profiles WHERE user_uid = ?', [testUID]);

  console.log('\n🎉 TOÀN BỘ KIỂM THỬ PHASE 12 ĐÃ VƯỢT QUA 100%!');
  process.exit(0);
}

runTests().catch(err => {
  console.error('❌ Lỗi kiểm thử Phase 12:', err);
  process.exit(1);
});
