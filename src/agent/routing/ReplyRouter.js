const path = require('path');
const confirmationManager = require('../ConfirmationManager');
const logger = require('../../utils/logger');

class ReplyRouter {
  constructor(options = {}) {
    this.confirmationManager = options.confirmationManager || confirmationManager;
  }

  /**
   * Nhận diện các tin nhắn reply dành riêng cho Legacy Commands hoặc Minigame
   * @param {object} event 
   * @returns {boolean}
   */
  isLegacyCommandReply(event) {
    if (!event || event.type !== 'message_reply' || !event.messageReply) {
      return false;
    }

    const sThreadID = String(event.threadID || '');
    const repliedMsgID = String(event.messageReply.messageID || '');
    const repliedBody = String(event.messageReply.body || '');

    // 1. global.client.handleReply (thuebot, ptg, autosend, help, shop, request, duyetbox, autorep, anti, cutvv, remind...)
    if (global.client && Array.isArray(global.client.handleReply)) {
      if (global.client.handleReply.some(h => String(h.messageID) === repliedMsgID)) {
        return true;
      }
    }

    // 2. Global reply contexts theo messageID
    if (global.vayReplyContexts && global.vayReplyContexts[repliedMsgID]) return true;
    if (global.leaveHistoryReplyContexts && global.leaveHistoryReplyContexts[repliedMsgID]) return true;
    if (global.checkttReplyContexts && global.checkttReplyContexts[repliedMsgID]) return true;
    if (global.checkbdReplyContexts && global.checkbdReplyContexts[repliedMsgID]) return true;

    // 3. Minigame Sessions & Signatures
    // 3.1 Tài Xỉu
    if (
      repliedBody.includes('SÒNG BẠC ONLINE') ||
      (global.taixiuSessions && global.taixiuSessions[sThreadID] && (
        String(global.taixiuSessions[sThreadID].messageID) === repliedMsgID ||
        global.taixiuSessions[sThreadID].status === 'open'
      ))
    ) {
      return true;
    }

    // 3.2 Bầu Cua
    if (
      repliedBody.includes('BẦU CUA OPEN') ||
      repliedBody.includes('BẦU CUA CÁ CỌP') ||
      (global.baucuaSessions && global.baucuaSessions[sThreadID] && (
        String(global.baucuaSessions[sThreadID].messageID) === repliedMsgID ||
        global.baucuaSessions[sThreadID].status === 'open'
      ))
    ) {
      return true;
    }

    // 3.3 Sicbo
    if (
      repliedBody.includes('SIC BO') ||
      (global.sicboSessions && global.sicboSessions[sThreadID] && (
        String(global.sicboSessions[sThreadID].messageID) === repliedMsgID ||
        global.sicboSessions[sThreadID].status === 'open'
      ))
    ) {
      return true;
    }

    // 3.4 Đuổi Hình Bắt Chữ
    if (
      repliedBody.includes('ĐUỔI HÌNH BẮT CHỮ') ||
      repliedBody.includes('Reply tin nhắn này kèm đáp án') ||
      (global.duoiHinhBatChuSessions && global.duoiHinhBatChuSessions[sThreadID])
    ) {
      return true;
    }

    // 3.5 Nối Từ
    if (
      repliedBody.includes('NỐI TỪ') ||
      (global.noituSessions && global.noituSessions[sThreadID])
    ) {
      return true;
    }

    // 3.6 Tìm kiếm nhạc (Music)
    if (
      repliedBody.includes('KẾT QUẢ TÌM KIẾM NHẠC') ||
      (global.musicSearchSessions && global.musicSearchSessions[sThreadID] && (
        String(global.musicSearchSessions[sThreadID].messageID) === repliedMsgID
      ))
    ) {
      return true;
    }

    // 3.7 Bóng đá
    if (/(?:⚽|🔴)\s*\[ID:\s*(\d+)\]/i.test(repliedBody)) {
      return true;
    }

    // 3.8 Thông báo Admin (sendallbox)
    if (repliedBody.startsWith('📢 **THÔNG BÁO TỪ ADMIN BOT** 📢')) {
      return true;
    }

    // 3.9 Menu / Bảng thông tin của thuebot & help
    if (
      repliedBody.includes("BẢNG GIÁ THUÊ BOT") ||
      repliedBody.includes("DANH SÁCH NHÓM THUÊ BOT") ||
      repliedBody.includes("DANH SÁCH NHÓM") ||
      repliedBody.includes("LỊCH SỬ ĐƠN HÀNG") ||
      repliedBody.includes("DANH SÁCH LỆNH CỦA BOT") ||
      repliedBody.includes("BẢNG MENU TRỢ GIÚP") ||
      repliedBody.includes("HƯỚNG DẪN DÙNG LỆNH")
    ) {
      return true;
    }

    return false;
  }

  /**
   * Phân luồng tin nhắn reply: AI Confirmation vs Legacy handleReply
   * @param {object} param0 
   * @returns {Promise<{ handled: boolean, handlerType: string, result?: any }>}
   */
  async routeReply({ api, event, config, legacyHandlerFn }) {
    if (!event || event.type !== 'message_reply' || !event.messageReply) {
      return { handled: false, handlerType: 'NONE' };
    }

    try {
      // 1. Kiểm tra xem tin nhắn có phải là reply vào một yêu cầu xác nhận của AI hay không
      const aiConfirmResult = await this.confirmationManager.handleReply({ api, event });
      if (aiConfirmResult.handled) {
        logger.info(`🎯 [ReplyRouter] Tin nhắn reply đã được xử lý bởi AI Confirmation Manager (result=${aiConfirmResult.success})`);
        return { handled: true, handlerType: 'AI_CONFIRMATION', result: aiConfirmResult };
      }

      // 2. Nhận diện tin nhắn reply thuộc về Legacy Command hoặc Minigame
      const isLegacy = this.isLegacyCommandReply(event);

      // 3. Chuyển tiếp sang Legacy Command handleReply
      if (typeof legacyHandlerFn === 'function') {
        const legacyResult = await legacyHandlerFn({ api, event, config });
        if (isLegacy) {
          logger.info(`🎯 [ReplyRouter] Tin nhắn reply thuộc về Legacy Command/Game, đã chuyển tiếp xử lý.`);
          return { handled: true, handlerType: 'LEGACY_COMMAND', result: legacyResult };
        }

        const isHandled = legacyResult && typeof legacyResult === 'object' && 'handled' in legacyResult
          ? Boolean(legacyResult.handled)
          : Boolean(legacyResult !== false && legacyResult !== null && legacyResult !== undefined);

        if (isHandled) {
          return { handled: true, handlerType: 'LEGACY_COMMAND', result: legacyResult };
        }
      }

      return { handled: false, handlerType: 'UNHANDLED' };
    } catch (err) {
      logger.error('❌ [ReplyRouter] Lỗi khi định tuyến message_reply:', err);
      return { handled: false, handlerType: 'ERROR', error: err.message };
    }
  }
}

module.exports = new ReplyRouter();
