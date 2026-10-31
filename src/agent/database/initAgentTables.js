const path = require('path');
const { execute } = require(path.resolve(__dirname, '../../../modules/utils/database'));
const logger = require(path.resolve(__dirname, '../../utils/logger'));

/**
 * Khởi tạo các bảng phục vụ AI Agent trong bot.db
 * Đảm bảo tính nhất quán dữ liệu xuyên suốt các Worker threads
 */
async function initAgentTables() {
  try {
    // 1. Bảng lưu trữ trạng thái xác nhận giao dịch (Persistent Confirmation)
    await execute(`
      CREATE TABLE IF NOT EXISTS pending_confirmations (
        confirm_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        bot_message_id TEXT NOT NULL UNIQUE,
        action_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    await execute(`
      CREATE INDEX IF NOT EXISTS idx_confirm_bot_msg 
      ON pending_confirmations (bot_message_id, status);
    `);

    await execute(`
      CREATE INDEX IF NOT EXISTS idx_confirm_thread_user 
      ON pending_confirmations (thread_id, user_id, status);
    `);

    // 2. Bảng lưu vết hành động và khóa trùng lặp (Idempotency Action Log)
    await execute(`
      CREATE TABLE IF NOT EXISTS agent_action_log (
        idempotency_key TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PROCESSING',
        result_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    await execute(`
      CREATE INDEX IF NOT EXISTS idx_action_thread_tool 
      ON agent_action_log (thread_id, tool_name);
    `);

    // 3. Bảng lưu trữ giới hạn tin nhắn AI (5-Hour Rolling Limit)
    await execute(`
      CREATE TABLE IF NOT EXISTS ai_user_rate_limits (
        thread_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        window_start INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (thread_id, user_id)
      );
    `);

    await execute(`
      CREATE INDEX IF NOT EXISTS idx_rate_thread_user 
      ON ai_user_rate_limits (thread_id, user_id);
    `);

    // 4. Khởi tạo database social_engine (user_profiles, memories, conversations)
    try {
      const socialDb = require(path.resolve(__dirname, '../../database/database'));
      await socialDb.ensureInit();
    } catch (sErr) {
      logger.warn(`⚠️ [AgentDB] Cảnh báo khởi tạo social_engine: ${sErr.message}`);
    }

    logger.info('✅ [AgentDB] Đã khởi tạo các bảng pending_confirmations, agent_action_log, ai_user_rate_limits và social_engine thành công.');
    return true;
  } catch (err) {
    logger.error('❌ [AgentDB] Lỗi khởi tạo bảng AI Agent:', err);
    throw err;
  }
}

module.exports = { initAgentTables };
