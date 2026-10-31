const assert = require('assert');
const path = require('path');
const layaEngine = require('../../agent/laya/LayaDecisionEngine');
const AgentEngine = require('../../agent/AgentEngine');
const toolRegistry = require('../../agent/tools/ToolRegistry');

async function runPhase9Tests() {
  console.log('🧪 BẮT ĐẦU KIỂM THỬ TỰ ĐỘNG: PHASE 9 — OPTIONAL LAYA LAYER\n');

  // ============================================================
  // 1. Kiểm thử Laya Decision Evaluation
  // ============================================================
  console.log('--- 1. Kiểm thử Laya Decision Evaluation ---');
  const decision1 = await layaEngine.evaluateDecision({
    toolName: 'check_balance',
    args: {},
    relationship: { affinity: 85 }
  });
  assert.strictEqual(decision1.approved, true, 'Quyết định phải được duyệt');
  assert.ok(decision1.confidence >= 0.8, 'Confidence phải cao');
  assert.ok(decision1.styleAdvice.includes('thân quen'), 'Phải có lời khuyên phong cách thân quen');
  console.log('  ✅ Laya đánh giá quyết định thành công kèm lời khuyên phong cách:', decision1.styleAdvice);

  // ============================================================
  // 2. Kiểm thử Tắt Laya (Disabled Bypass)
  // ============================================================
  console.log('\n--- 2. Kiểm thử Khi Laya Tắt (Bypass Mode) ---');
  layaEngine.enabled = false;
  const decisionBypass = await layaEngine.evaluateDecision({
    toolName: 'transfer_money',
    args: { amount: 50000 }
  });
  assert.strictEqual(decisionBypass.approved, true, 'Khi Laya tắt vẫn phải duyệt');
  assert.strictEqual(decisionBypass.bypass, true, 'Trạng thái phải là bypass');
  console.log('  ✅ Khi Laya bị tắt, Agent tiếp tục hoạt động bình thường qua Bypass');
  layaEngine.enabled = true; // Bật lại

  // ============================================================
  // 3. Kiểm thử Tích hợp Laya vào AgentEngine
  // ============================================================
  console.log('\n--- 3. Kiểm thử Tích hợp Laya vào AgentEngine ---');
  const engine = new AgentEngine({
    providerRouter: {
      chat: async () => ({
        text: 'Đang kiểm tra số dư...',
        toolCalls: [{ id: 'call_1', name: 'check_balance', arguments: {} }],
        provider: 'Mock',
        model: 'mock'
      })
    },
    toolRegistry
  });

  const res = await engine.processMessage({
    threadID: 't1',
    senderID: 'u1',
    messageText: 'xem số dư'
  });

  assert.ok(res.toolResults.length > 0, 'Phải có kết quả tool');
  assert.strictEqual(res.toolResults[0].toolName, 'check_balance', 'Tool name là check_balance');
  console.log('  ✅ AgentEngine phối hợp trơn tru với Laya và ToolRegistry');

  console.log('\n🎉 TOÀN BỘ KIỂM THỬ PHASE 9 ĐÃ VƯỢT QUA 100%!');
  process.exit(0);
}

runPhase9Tests().catch(err => {
  console.error('❌ Lỗi kiểm thử Phase 9:', err);
  process.exit(1);
});
