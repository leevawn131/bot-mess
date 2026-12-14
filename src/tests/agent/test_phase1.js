process.env.NODE_ENV = 'test';
const assert = require('assert');
const path = require('path');
const MockProvider = require('../../agent/providers/MockProvider');
const ProviderRouter = require('../../agent/providers/ProviderRouter');
const AgentEngine = require('../../agent/AgentEngine');
const agentQueue = require('../../agent/queue/AgentQueue');
const aiGateway = require('../../agent/AIGateway');

async function runPhase1Tests() {
  console.log('🧪 BẮT ĐẦU KIỂM THỬ TỰ ĐỘNG: PHASE 1 — AI SKELETON\n');

  // ============================================================
  // 1. Kiểm thử MockProvider
  // ============================================================
  console.log('--- 1. Kiểm thử MockProvider ---');
  const mock = new MockProvider();

  // Test 1.1: Health check
  const health = await mock.health();
  assert.strictEqual(health.ok, true, 'Health check phải trả về ok: true');
  console.log('  ✅ MockProvider.health() passed');

  // Test 1.2: Intent nghe nhạc -> tool play_music
  const musicRes = await mock.chat('ê bật See You Again đi', { tools: [{ name: 'play_music' }] });
  assert.strictEqual(musicRes.toolCalls.length, 1, 'Phải sinh 1 tool call cho nhạc');
  assert.strictEqual(musicRes.toolCalls[0].name, 'play_music', 'Tên tool phải là play_music');
  assert.strictEqual(musicRes.toolCalls[0].arguments.query, 'See You Again', 'Query bài hát phải là See You Again');
  console.log('  ✅ MockProvider phát hiện intent nghe nhạc và sinh tool call play_music chuẩn xác');

  // Test 1.3: Intent chuyển tiền -> tool transfer_money
  const transferRes = await mock.chat('chuyển 50k cho Nam', { tools: [{ name: 'transfer_money' }] });
  assert.strictEqual(transferRes.toolCalls.length, 1, 'Phải sinh 1 tool call cho chuyển tiền');
  assert.strictEqual(transferRes.toolCalls[0].name, 'transfer_money', 'Tên tool phải là transfer_money');
  assert.strictEqual(transferRes.toolCalls[0].arguments.amount, 50000, 'Số tiền phải là 50000');
  assert.strictEqual(transferRes.toolCalls[0].arguments.recipient, 'Nam', 'Người nhận phải là Nam');
  console.log('  ✅ MockProvider phát hiện intent chuyển tiền và parse số tiền 50k -> 50,000 chuẩn xác');

  // Test 1.4: Intent kiểm tra số dư
  const balRes = await mock.chat('kiểm tra số dư giúp mình', { tools: [{ name: 'check_balance' }] });
  assert.strictEqual(balRes.toolCalls[0].name, 'check_balance', 'Tên tool phải là check_balance');
  console.log('  ✅ MockProvider phát hiện intent kiểm tra số dư');

  // Test 1.5: Conversational response khi có tool output
  const followUp = await mock.chat([
    { role: 'user', content: 'bật See You Again' },
    { role: 'assistant', content: 'Đang tìm nhạc...' },
    { role: 'tool', content: JSON.stringify({ tool: 'play_music', success: true, title: 'See You Again - Wiz Khalifa' }) }
  ]);
  assert.ok(followUp.text.includes('See You Again - Wiz Khalifa'), 'Phản hồi phải chứa tên bài hát đã bật');
  console.log('  ✅ MockProvider phản hồi sau khi nhận tool result thành công');

  // Test 1.6: Mô phỏng lỗi và timeout
  let errorCaught = false;
  try {
    await mock.chat('test error', { simulateError: true });
  } catch (e) {
    errorCaught = true;
  }
  assert.strictEqual(errorCaught, true, 'Phải ném lỗi khi simulateError: true');
  console.log('  ✅ MockProvider mô phỏng lỗi thành công');

  // ============================================================
  // 2. Kiểm thử ProviderRouter & Fallback
  // ============================================================
  console.log('\n--- 2. Kiểm thử ProviderRouter ---');
  const chain = ProviderRouter.getProviderChain();
  assert.ok(chain.length > 0, 'Chuỗi provider không được rỗng');
  assert.ok(chain.includes('mock'), 'Chuỗi provider bắt buộc phải có mock');
  console.log('  ✅ Chuỗi provider hoạt động:', chain);

  const routerRes = await ProviderRouter.chat('xin chào bạn', { forceProvider: 'mock' });
  assert.ok(routerRes.text.length > 0, 'Router phải trả về văn bản phản hồi');
  assert.strictEqual(routerRes.provider, 'Mock', 'Provider phải là Mock');
  console.log('  ✅ ProviderRouter.chat() trả lời thành công');

  // ============================================================
  // 3. Kiểm thử AgentQueue
  // ============================================================
  console.log('\n--- 3. Kiểm thử AgentQueue ---');
  const executionOrder = [];
  const threadTest = 'thread_test_101';

  // Đẩy 3 task tuần tự vào cùng 1 thread
  const p1 = agentQueue.enqueue({
    threadID: threadTest,
    senderID: 'user_1',
    taskFn: async () => {
      await new Promise(r => setTimeout(r, 40));
      executionOrder.push('A');
      return 'A';
    }
  });

  const p2 = agentQueue.enqueue({
    threadID: threadTest,
    senderID: 'user_1',
    taskFn: async () => {
      await new Promise(r => setTimeout(r, 20));
      executionOrder.push('B');
      return 'B';
    }
  });

  const p3 = agentQueue.enqueue({
    threadID: threadTest,
    senderID: 'user_2',
    taskFn: async () => {
      executionOrder.push('C');
      return 'C';
    }
  });

  await Promise.all([p1, p2, p3]);
  assert.deepStrictEqual(executionOrder, ['A', 'B', 'C'], 'Các tác vụ trong cùng thread phải hoàn thành tuần tự A -> B -> C');
  console.log('  ✅ AgentQueue đảm bảo tuần tự A -> B -> C trong cùng một thread');

  // ============================================================
  // 4. Kiểm thử AgentEngine
  // ============================================================
  console.log('\n--- 4. Kiểm thử AgentEngine ---');
  const engine = new AgentEngine({
    providerRouter: {
      chat: (prompt, options) => ProviderRouter.chat(prompt, { ...options, forceProvider: 'mock' })
    }
  });
  const engineRes = await engine.processMessage({
    threadID: '12345',
    senderID: '67890',
    messageText: 'bật See You Again đi',
    tools: [{ name: 'play_music' }]
  });
  assert.ok(engineRes.replyText, 'Engine phải trả về replyText');
  assert.strictEqual(engineRes.toolResults.length, 1, 'Engine phải thực thi 1 tool');
  assert.strictEqual(engineRes.toolResults[0].toolName, 'play_music', 'Tool đã thực thi là play_music');
  console.log('  ✅ AgentEngine điều phối vòng lặp tool calling thành công');

  // ============================================================
  // 5. Kiểm thử AIGateway Trigger Detection
  // ============================================================
  console.log('\n--- 5. Kiểm thử AIGateway Trigger Detection ---');
  const botUID = '100099999999999';

  // Case 5.1: Lệnh prefix (!music) -> KHÔNG kích hoạt AI
  const trigPrefix = aiGateway.isTriggered({
    event: { body: '!music See You Again', threadID: 'box1', senderID: 'user1' },
    prefix: '!',
    botID: botUID
  });
  assert.strictEqual(trigPrefix, false, 'Lệnh prefix tuyệt đối không được kích hoạt AI');
  console.log('  ✅ Case 5.1: !music không kích hoạt AI');

  // Case 5.2: Chat trong nhóm bình thường không tag bot -> KHÔNG kích hoạt
  const trigChat = aiGateway.isTriggered({
    event: { body: 'hôm nay nóng vl', threadID: 'box1', senderID: 'user1', isGroup: true },
    prefix: '!',
    botID: botUID
  });
  assert.strictEqual(trigChat, false, 'Chat nhóm bình thường không kích hoạt AI');
  console.log('  ✅ Case 5.2: Chat nhóm thông thường không kích hoạt AI');

  // Case 5.3: Chat riêng 1-1 với Bot (DM / Inbox) -> KÍCH HOẠT
  const trigDM = aiGateway.isTriggered({
    event: { body: 'chào bot', threadID: 'user1', senderID: 'user1', isGroup: false },
    prefix: '!',
    botID: botUID
  });
  assert.strictEqual(trigDM, true, 'Inbox 1-1 phải kích hoạt AI');
  console.log('  ✅ Case 5.3: Inbox 1-1 kích hoạt AI thành công');

  // Case 5.4: Mention bot trong nhóm -> KÍCH HOẠT
  const trigMention = aiGateway.isTriggered({
    event: {
      body: '@Bot ê bật nhạc',
      threadID: 'box1',
      senderID: 'user1',
      isGroup: true,
      mentions: { [botUID]: 'Bot' }
    },
    prefix: '!',
    botID: botUID
  });
  assert.strictEqual(trigMention, true, 'Tag bot trong nhóm phải kích hoạt AI');
  console.log('  ✅ Case 5.4: Tag bot trong nhóm kích hoạt AI thành công');

  // Case 5.5: Reply tin nhắn của bot -> KÍCH HOẠT
  const trigReply = aiGateway.isTriggered({
    event: {
      type: 'message_reply',
      body: 'hay đấy',
      threadID: 'box1',
      senderID: 'user1',
      messageReply: { senderID: botUID, body: 'Đây là bài hát của bạn' }
    },
    prefix: '!',
    botID: botUID
  });
  assert.strictEqual(trigReply, true, 'Reply tin nhắn bot phải kích hoạt AI');
  console.log('  ✅ Case 5.5: Reply tin nhắn bot kích hoạt AI thành công');

  // Case 5.6: Làm sạch text (loại bỏ tag bot)
  const cleaned = aiGateway.cleanMessageText('@Bot ê bật See You Again đi', { [botUID]: 'Bot' }, botUID);
  assert.strictEqual(cleaned, 'ê bật See You Again đi', 'Phải làm sạch @Bot khỏi câu hỏi');
  console.log('  ✅ Case 5.6: Làm sạch tag bot thành công: "' + cleaned + '"');

  console.log('\n🎉 TOÀN BỘ KIỂM THỬ PHASE 1 ĐÃ VƯỢT QUA 100%!');
}

runPhase1Tests().catch(err => {
  console.error('❌ Lỗi kiểm thử Phase 1:', err);
  process.exit(1);
});
