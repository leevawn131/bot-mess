const path = require('path');
const { execute } = require(path.resolve(__dirname, '../../../modules/utils/database'));
const logger = require(path.resolve(__dirname, '../../utils/logger'));

class ConfirmationRepository {
  /**
   * Tạo bản ghi yêu cầu xác nhận mới
   */
  async create({ confirmId, threadID, userID, botMessageID, actionType, payload, expiresAt }) {
    const now = Date.now();
    const payloadStr = typeof payload === 'string' ? payload : JSON.stringify(payload);

    await execute(
      `INSERT INTO pending_confirmations 
       (confirm_id, thread_id, user_id, bot_message_id, action_type, payload_json, expires_at, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`,
      [confirmId, String(threadID), String(userID), String(botMessageID), actionType, payloadStr, expiresAt, now, now]
    );

    return {
      confirmId,
      threadID: String(threadID),
      userID: String(userID),
      botMessageID: String(botMessageID),
      actionType,
      payload,
      expiresAt,
      status: 'PENDING'
    };
  }

  /**
   * Tìm yêu cầu xác nhận theo botMessageID
   */
  async findByBotMessageId(botMessageID) {
    const rows = await execute(
      `SELECT * FROM pending_confirmations WHERE bot_message_id = ?`,
      [String(botMessageID)]
    );
    if (!rows || rows.length === 0) return null;

    const row = rows[0];
    let payload = {};
    try {
      payload = JSON.parse(row.payload_json);
    } catch (_) {}

    return {
      confirmId: row.confirm_id,
      threadID: row.thread_id,
      userID: row.user_id,
      botMessageID: row.bot_message_id,
      actionType: row.action_type,
      payload,
      expiresAt: Number(row.expires_at),
      status: row.status,
      createdAt: Number(row.created_at)
    };
  }

  /**
   * Nhận quyền thực thi xác nhận (Atomic State Transition chống race condition)
   * Chỉ 1 request duy nhất chuyển được từ PENDING -> CLAIMED
   */
  async atomicClaim({ botMessageID, userID, threadID }) {
    const now = Date.now();
    const sBotMsgID = String(botMessageID);
    const sUserID = String(userID);
    const sThreadID = String(threadID);

    // 1. Kiểm tra tồn tại trước để phân loại lỗi rõ ràng
    const existing = await this.findByBotMessageId(sBotMsgID);
    if (!existing) {
      return { success: false, reason: 'NOT_FOUND' };
    }
    if (existing.threadID !== sThreadID) {
      return { success: false, reason: 'WRONG_THREAD' };
    }
    if (existing.userID !== sUserID) {
      return { success: false, reason: 'WRONG_USER', expectedUser: existing.userID };
    }
    if (existing.expiresAt <= now || existing.status === 'EXPIRED') {
      await execute(`UPDATE pending_confirmations SET status = 'EXPIRED', updated_at = ? WHERE bot_message_id = ?`, [now, sBotMsgID]);
      return { success: false, reason: 'EXPIRED' };
    }
    if (existing.status !== 'PENDING') {
      return { success: false, reason: 'ALREADY_PROCESSED', status: existing.status };
    }

    // 2. Chuyển trạng thái nguyên tử Atomic Update
    const result = await execute(
      `UPDATE pending_confirmations 
       SET status = 'CLAIMED', updated_at = ? 
       WHERE bot_message_id = ? AND user_id = ? AND thread_id = ? AND status = 'PENDING' AND expires_at > ?`,
      [now, sBotMsgID, sUserID, sThreadID, now]
    );

    const affected = (result && (result.changes || result.affectedRows)) || 0;
    if (affected === 1) {
      return { success: true, record: existing };
    }

    return { success: false, reason: 'RACE_LOST' };
  }

  /**
   * Cập nhật trạng thái sau khi thực thi xong
   */
  async updateStatus(confirmId, status) {
    const now = Date.now();
    await execute(
      `UPDATE pending_confirmations SET status = ?, updated_at = ? WHERE confirm_id = ?`,
      [status, now, confirmId]
    );
  }
}

module.exports = new ConfirmationRepository();
