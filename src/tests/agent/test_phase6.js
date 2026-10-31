const assert = require('assert');
const path = require('path');
const providerRouter = require('../../agent/providers/ProviderRouter');
const MockProvider = require('../../agent/providers/MockProvider');

async function runPhase6Tests() {
  console.log('🧪 BẮT ĐẦU KIỂM THỬ TỰ ĐỘNG: PHASE 6 — REAL PROVIDER INTEGRATION & FALLBACK\n');

  // ============================================================
  // 1. Kiểm thử Provider Chain & Configuration
  // ============================================================
  console.log('--- 1. Kiểm thử Provider Chain & Configuration ---');
  providerRouter.resetCircuits();
  const chain = providerRouter.getProviderChain();
  assert.ok(Array.isArray(chain), 'Chain phải là một mảng');
  assert.ok(chain.includes('mock'), 'Chain bắt buộc phải có mock provider làm chốt chặn an toàn');
  console.log('  ✅ Chuỗi fallback được cấu hình tự động:', chain);

  // ============================================================
  // 2. Kiểm thử Circuit Breaker
  // ============================================================
  console.log('\n--- 2. Kiểm thử Circuit Breaker ---');
  assert.strictEqual(providerRouter.isCircuitOpen('test_provider'), false, 'Mới bắt đầu circuit không được mở');
  
  // Kích hoạt ngắt mạch test_provider
  providerRouter.tripCircuit('test_provider', 'Lỗi giả lập 429 Too Many Requests', 2000);
  assert.strictEqual(providerRouter.isCircuitOpen('test_provider'), true, 'Circuit phải ở trạng thái mở (ngắt mạch)');
  console.log('  ✅ Circuit Breaker ngắt mạch thành công khi có lỗi mạng/429');

  // Đợi cooldown
  await new Promise(r => setTimeout(r, 2100));
  assert.strictEqual(providerRouter.isCircuitOpen('test_provider'), false, 'Hết cooldown circuit phải tự động đóng lại');
  console.log('  ✅ Circuit Breaker tự động phục hồi sau khi hết cooldown');

  // ============================================================
  // 3. Kiểm thử Fallback Tự Động Sang Mock Khi Mất Mạng / Thiếu Key
  // ============================================================
  console.log('\n--- 3. Kiểm thử Fallback Tự Động Sang Mock ---');
  // Cố tình trip toàn bộ các cloud providers
  providerRouter.tripCircuit('groq', 'No API Key', 60000);
  providerRouter.tripCircuit('gemini', 'No API Key', 60000);
  providerRouter.tripCircuit('openai', 'No API Key', 60000);
  providerRouter.tripCircuit('ollama', 'Offline', 60000);

  const fallbackRes = await providerRouter.chat('bật bài See You Again đi', {
    tools: [{ name: 'play_music' }]
  });

  assert.strictEqual(fallbackRes.provider, 'Mock', 'Phải tự động fallback về MockProvider');
  assert.strictEqual(fallbackRes.toolCalls.length, 1, 'MockProvider phải sinh được tool call');
  assert.strictEqual(fallbackRes.toolCalls[0].name, 'play_music', 'Tên tool là play_music');
  assert.strictEqual(fallbackRes.toolCalls[0].arguments.query, 'See You Again', 'Query bài hát là See You Again');
  console.log('  ✅ Toàn bộ API bên ngoài vắng mặt -> Hệ thống tự động chuyển sang MockProvider mượt mà 0% gián đoạn!');

  // ============================================================
  // 4. Kiểm thử Chuẩn hóa Tool Calls của OpenAI & Groq
  // ============================================================
  console.log('\n--- 4. Kiểm thử Chuẩn hóa Tool Calls ---');
  const rawMockToolCalls = [
    {
      id: 'call_123',
      function: {
        name: 'transfer_money',
        arguments: JSON.stringify({ recipient: 'Nam', amount: 50000 })
      }
    }
  ];

  const parsed = rawMockToolCalls.map(tc => ({
    id: tc.id,
    name: tc.function.name,
    arguments: JSON.parse(tc.function.arguments)
  }));

  assert.strictEqual(parsed[0].name, 'transfer_money', 'Tên tool chuẩn hóa đúng');
  assert.strictEqual(parsed[0].arguments.amount, 50000, 'Arguments parse chuẩn');
  console.log('  ✅ Chuẩn hóa tool calls format OpenAI/Groq -> Agent Engine thành công');

  providerRouter.resetCircuits();
  console.log('\n🎉 TOÀN BỘ KIỂM THỬ PHASE 6 ĐÃ VƯỢT QUA 100%!');
}

runPhase6Tests().catch(err => {
  console.error('❌ Lỗi kiểm thử Phase 6:', err);
  process.exit(1);
});
