const path = require('path');
const confirmationRepo = require('./confirmation/ConfirmationRepository');
const logger = require(path.resolve(__dirname, '../utils/logger'));

class ConfirmationManager {
  constructor() {
    this.repo = confirmationRepo;
    // Map lưu trữ executors cho từng loại action: actionType -> async function(record, api, event)
    this.executors = new Map();
  }

  /**
   * Đăng ký executor cho một loại hành động cần xác nhận
   * @param {string} actionType 
   * @param {Function} executorFn 
   */
  registerExecutor(actionType, executorFn) {
    this.executors.set(actionType, executorFn);
  }

  /**
   * Tạo yêu cầu xác nhận và gửi thông điệp tới người dùng
   */
  async requestConfirmation({ threadID, userID, actionType, payload, promptMessage, api, replyToMessageID, ttlSeconds = 60 }) {
    if (!api || typeof api.sendMessage !== 'function') {
      throw new Error('API Facebook không khả dụng để gửi prompt xác nhận');
    }

    const confirmId = `conf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const expiresAt = Date.now() + ttlSeconds * 1000;

    // Gửi tin nhắn yêu cầu xác nhận
    const botMsg = await new Promise((resolve, reject) => {
      api.sendMessage(promptMessage, threadID, (err, info) => {
        if (err) return reject(err);
        resolve(info);
      }, replyToMessageID);
    });

    const botMessageID = botMsg ? botMsg.messageID : null;
    if (!botMessageID) {
      throw new Error('Không lấy được messageID của tin nhắn xác nhận');
    }

    // Lưu vào database SQLite
    await this.repo.create({
      confirmId,
      threadID,
      userID,
      botMessageID,
      actionType,
      payload,
      expiresAt
    });

    logger.info(`📝 [Confirmation] Đã tạo yêu cầu confirmId=${confirmId} cho user=${userID} thread=${threadID} botMsg=${botMessageID}`);
    return { confirmId, botMessageID, expiresAt };
  }

  /**
   * Xử lý khi người dùng Reply vào một tin nhắn của bot
   * @param {object} param0 
   * @returns {Promise<{ handled: boolean, success?: boolean, reason?: string }>}
   */
  async handleReply({ api, event }) {
    if (!event || event.type !== 'message_reply' || !event.messageReply) {
      return { handled: false };
    }

    const repliedMsgID = String(event.messageReply.messageID);
    const sUserID = String(event.senderID);
    const sThreadID = String(event.threadID);
    const body = String(event.body || '').trim().toLowerCase();

    // 1. Kiểm tra xem tin nhắn được reply có nằm trong bảng pending_confirmations không
    const pending = await this.repo.findByBotMessageId(repliedMsgID);
    if (!pending) {
      // Không phải reply vào tin xác nhận của AI -> Bỏ qua để legacy handleReply xử lý
      return { handled: false };
    }

    logger.info(`🔍 [Confirmation] Bắt được reply tới tin xác nhận ${repliedMsgID} từ user=${sUserID}`);

    // 2. Kiểm tra ý định xác nhận hay hủy bỏ
    const isConfirm = /^(đúng|đồng ý|ok|xác nhận|chuyển đi|yes|y|chuyển|kick|đuổi|thực hiện)$/i.test(body);
    const isCancel = /^(hủy|không|cancel|thôi|no|n|hủy bỏ)$/i.test(body);

    if (!isConfirm && !isCancel) {
      api.sendMessage(
        '⚠️ Vui lòng reply "Đồng ý" để xác nhận thực hiện hoặc "Hủy" để hủy bỏ giao dịch.',
        sThreadID,
        undefined,
        event.messageID
      );
      return { handled: true, reason: 'INVALID_REPLY' };
    }

    // 3. Nếu người dùng chọn Hủy
    if (isCancel) {
      if (pending.userID !== sUserID) {
        api.sendMessage('⚠️ Chỉ người khởi tạo giao dịch mới có quyền hủy.', sThreadID, undefined, event.messageID);
        return { handled: true, reason: 'WRONG_USER' };
      }

      await this.repo.updateStatus(pending.confirmId, 'CANCELLED');
      api.sendMessage('🚫 Đã hủy giao dịch theo yêu cầu của bạn.', sThreadID, undefined, event.messageID);
      return { handled: true, success: true, action: 'CANCELLED' };
    }

    // 4. Nếu người dùng chọn Đồng ý -> Thực hiện Atomic Claim
    const claimResult = await this.repo.atomicClaim({
      botMessageID: repliedMsgID,
      userID: sUserID,
      threadID: sThreadID
    });

    if (!claimResult.success) {
      let errorMsg = '❌ Không thể thực hiện giao dịch.';
      if (claimResult.reason === 'WRONG_USER') {
        errorMsg = '⚠️ Bạn không phải là người khởi tạo yêu cầu này nên không thể xác nhận thay.';
      } else if (claimResult.reason === 'EXPIRED') {
        errorMsg = '⌛ Yêu cầu xác nhận này đã hết hạn. Vui lòng tạo yêu cầu mới.';
      } else if (claimResult.reason === 'ALREADY_PROCESSED' || claimResult.reason === 'RACE_LOST') {
        errorMsg = '⚠️ Giao dịch này đã được xác nhận hoặc đang được xử lý rồi.';
      }
      api.sendMessage(errorMsg, sThreadID, undefined, event.messageID);
      return { handled: true, success: false, reason: claimResult.reason };
    }

    // 5. Tìm executor đã đăng ký cho actionType
    const record = claimResult.record;
    const executor = this.executors.get(record.actionType);

    if (!executor) {
      await this.repo.updateStatus(record.confirmId, 'FAILED');
      api.sendMessage(`❌ Chưa có bộ xử lý cho hành động "${record.actionType}".`, sThreadID, undefined, event.messageID);
      return { handled: true, success: false, reason: 'NO_EXECUTOR' };
    }

    // 6. Thực thi executor với REVALIDATION bắt buộc
    try {
      const executionResult = await executor(record, api, event);
      await this.repo.updateStatus(record.confirmId, 'COMPLETED');
      return { handled: true, success: true, result: executionResult };
    } catch (execErr) {
      logger.error(`❌ [Confirmation] Lỗi khi thực thi action ${record.actionType}:`, execErr);
      await this.repo.updateStatus(record.confirmId, 'FAILED');
      api.sendMessage(`❌ Giao dịch thất bại: ${execErr.message || 'Lỗi hệ thống'}`, sThreadID, undefined, event.messageID);
      return { handled: true, success: false, error: execErr.message };
    }
  }
}

module.exports = new ConfirmationManager();
