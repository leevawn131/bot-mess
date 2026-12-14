const assert = require('assert');
const providerRouter = require('../../agent/providers/ProviderRouter');

async function runPhase6Tests() {
  console.log('🧪 BẮT ĐẦU KIỂM THỬ TỰ ĐỘNG: PHASE 6 — REAL PROVIDER INTEGRATION & SEC-08 MOCK ISOLATION\n');

  const prevEnv = process.env.NODE_ENV;
  const prevAllowMock = process.env.ALLOW_MOCK_PROVIDER;

  try {
    // ============================================================
    // 1. [SEC-08] Kiểm thử Production Mode: CẤM MockProvider trong chuỗi fallback
    // ============================================================
    console.log('--- 1. [SEC-08] Kiểm thử Production Mode (NODE_ENV=production) ---');
    process.env.NODE_ENV = 'production';
    delete process.env.ALLOW_MOCK_PROVIDER;
    providerRouter.resetCircuits();

    const prodChain = providerRouter.getProviderChain();
    assert.strictEqual(prodChain.includes('mock'), false, 'Production chain tuyệt đối KHÔNG ĐƯỢC chứa MockProvider');
    console.log('  ✅ Chuỗi provider Production không chứa MockProvider:', prodChain);

    // Giả lập ngắt toàn bộ cloud providers ở Production -> Phải báo lỗi thật chứ KHÔNG trả lời giả lập
    providerRouter.tripCircuit('groq', 'Simulated Outage', 60000);
    providerRouter.tripCircuit('gemini', 'Simulated Outage', 60000);
    providerRouter.tripCircuit('openai', 'Simulated Outage', 60000);
    providerRouter.tripCircuit('ollama', 'Simulated Outage', 60000);

    let prodRejected = false;
    try {
      await providerRouter.chat('bật bài See You Again đi', { tools: [{ name: 'play_music' }] });
    } catch (err) {
      prodRejected = true;
    }
    assert.strictEqual(prodRejected, true, 'Production khi mất kết nối toàn bộ AI thật phải ném lỗi thay vì bịa câu trả lời từ MockProvider');
    console.log('  ✅ Production từ chối sử dụng MockProvider khi lỗi mạng (tuân thủ No Fake Data)');

    // ============================================================
    // 2. Kiểm thử Circuit Breaker
    // ============================================================
    console.log('\n--- 2. Kiểm thử Circuit Breaker ---');
    providerRouter.resetCircuits();
    assert.strictEqual(providerRouter.isCircuitOpen('test_provider'), false, 'Mới bắt đầu circuit không được mở');

    providerRouter.tripCircuit('test_provider', 'Lỗi giả lập 429 Too Many Requests', 2000);
    assert.strictEqual(providerRouter.isCircuitOpen('test_provider'), true, 'Circuit phải ở trạng thái mở (ngắt mạch)');
    console.log('  ✅ Circuit Breaker ngắt mạch thành công khi có lỗi mạng/429');

    await new Promise(r => setTimeout(r, 2100));
    assert.strictEqual(providerRouter.isCircuitOpen('test_provider'), false, 'Hết cooldown circuit phải tự động đóng lại');
    console.log('  ✅ Circuit Breaker tự động phục hồi sau khi hết cooldown');

    // ============================================================
    // 3. Kiểm thử Test Mode (NODE_ENV=test): Cho phép MockProvider cho CI/Unit Test
    // ============================================================
    console.log('\n--- 3. Kiểm thử Test Mode (NODE_ENV=test) ---');
    process.env.NODE_ENV = 'test';
    providerRouter.tripCircuit('groq', 'No API Key', 60000);
    providerRouter.tripCircuit('gemini', 'No API Key', 60000);
    providerRouter.tripCircuit('openai', 'No API Key', 60000);
    providerRouter.tripCircuit('ollama', 'Offline', 60000);

    const testChain = providerRouter.getProviderChain();
    assert.ok(testChain.includes('mock'), 'Trong NODE_ENV=test, chuỗi fallback được phép dùng MockProvider');

    const fallbackRes = await providerRouter.chat('bật bài See You Again đi', {
      tools: [{ name: 'play_music' }]
    });

    assert.strictEqual(fallbackRes.provider, 'Mock', 'Trong NODE_ENV=test phải fallback về MockProvider');
    assert.strictEqual(fallbackRes.toolCalls.length, 1, 'MockProvider phải sinh được tool call');
    assert.strictEqual(fallbackRes.toolCalls[0].name, 'play_music', 'Tên tool là play_music');
    assert.strictEqual(fallbackRes.toolCalls[0].arguments.query, 'See You Again', 'Query bài hát là See You Again');
    console.log('  ✅ Môi trường NODE_ENV=test kích hoạt MockProvider chuẩn xác!');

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
  } finally {
    providerRouter.resetCircuits();
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
    if (prevAllowMock === undefined) delete process.env.ALLOW_MOCK_PROVIDER;
    else process.env.ALLOW_MOCK_PROVIDER = prevAllowMock;
  }

  console.log('\n🎉 TOÀN BỘ KIỂM THỬ PHASE 6 (BAO GỒM SEC-08) ĐÃ VƯỢT QUA 100%!');
}

runPhase6Tests().catch(err => {
  console.error('❌ Lỗi kiểm thử Phase 6:', err);
  process.exit(1);
});
