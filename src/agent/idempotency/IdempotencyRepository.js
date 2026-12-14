const path = require('path');
const { execute } = require(path.resolve(__dirname, '../../../modules/utils/database'));
const logger = require(path.resolve(__dirname, '../../utils/logger'));

class IdempotencyRepository {
  /**
   * Tạo khóa duy nhất cho hành động
   */
  buildKey({ threadID, userID, messageID, toolName, extra = '' }) {
    return `${threadID}:${userID}:${messageID}:${toolName}:${extra}`;
  }

  /**
   * Cố gắng lấy khóa thực thi độc quyền cho tác vụ (Atomic Insert)
   * @param {object} param0 
   * @returns {Promise<{ acquired: boolean, existingRecord?: object }>}
   */
  async acquireLock({ key, threadID, userID, messageID, toolName }) {
    const now = Date.now();
    try {
      const res = await execute(
        `INSERT INTO agent_action_log 
         (idempotency_key, thread_id, user_id, message_id, tool_name, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'PROCESSING', ?, ?)`,
        [key, String(threadID), String(userID), String(messageID), toolName, now, now]
      );

      const affected = (res && (res.changes || res.affectedRows)) || 0;
      if (affected === 1) {
        return { acquired: true };
      }
    } catch (err) {
      // Bắt lỗi trùng lặp khóa chính SQLite (SQLITE_CONSTRAINT_PRIMARYKEY)
      if (String(err.message).includes('UNIQUE') || String(err.message).includes('PRIMARY KEY')) {
        // Đã tồn tại bản ghi trước đó
      } else {
        logger.error(`❌ [Idempotency] Lỗi SQLite khi acquireLock:`, err);
        throw err;
      }
    }

    // Nếu không insert được, đọc lại bản ghi cũ
    const rows = await execute(
      `SELECT * FROM agent_action_log WHERE idempotency_key = ?`,
      [key]
    );

    if (rows && rows.length > 0) {
      const existing = rows[0];
      let result = null;
      try {
        result = existing.result_json ? JSON.parse(existing.result_json) : null;
      } catch (_) {}

      // Nếu đang processing nhưng đã quá 60s -> coi như worker cũ bị crash, dùng CAS atomic để re-claim duy nhất 1 luồng
      if (existing.status === 'PROCESSING' && (now - Number(existing.updated_at || existing.created_at)) > 60000) {
        const reclaimRes = await execute(
          `UPDATE agent_action_log
           SET status = 'PROCESSING', updated_at = ?
           WHERE idempotency_key = ? AND status = 'PROCESSING' AND updated_at = ?`,
          [now, key, existing.updated_at]
        );
        const reclaimed = (reclaimRes && (reclaimRes.changes || reclaimRes.affectedRows)) || 0;
        if (reclaimed === 1) {
          return { acquired: true, recovered: true };
        }
      }

      return {
        acquired: false,
        existingRecord: {
          key: existing.idempotency_key,
          status: existing.status,
          result
        }
      };
    }

    return { acquired: false };
  }

  /**
   * Đánh dấu tác vụ hoàn tất với kết quả trả về
   */
  async complete(key, result) {
    const now = Date.now();
    const resultStr = typeof result === 'string' ? result : JSON.stringify(result || {});
    await execute(
      `UPDATE agent_action_log SET status = 'COMPLETED', result_json = ?, updated_at = ? WHERE idempotency_key = ?`,
      [resultStr, now, key]
    );
  }

  /**
   * Đánh dấu tác vụ thất bại
   */
  async fail(key, error) {
    const now = Date.now();
    const errorStr = JSON.stringify({ error: String(error && error.message ? error.message : error) });
    await execute(
      `UPDATE agent_action_log SET status = 'FAILED', result_json = ?, updated_at = ? WHERE idempotency_key = ?`,
      [errorStr, now, key]
    );
  }
}

module.exports = new IdempotencyRepository();
