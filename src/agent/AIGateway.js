const path = require('path');
const AgentEngine = require('./AgentEngine');
const agentQueue = require('./queue/AgentQueue');
const logger = require(path.resolve(__dirname, '../utils/logger'));

class AIGateway {
  constructor(options = {}) {
    this.engine = options.engine || new AgentEngine();
    this.queue = options.queue || agentQueue;
  }

  /**
   * Kiểm tra xem tin nhắn có thỏa mãn điều kiện kích hoạt AI Agent hay không
   * @param {object} param0 
   * @returns {boolean}
   */
  isTriggered({ event, prefix = '!', botID }) {
    if (!event || !event.body) return false;

    // 1. Tuyệt đối KHÔNG xử lý nếu là lệnh có prefix
    if (event.body.startsWith(prefix)) {
      return false;
    }

    // 1b. Bỏ qua nếu là yêu cầu tìm mẫu CapCut (đã có event capcutChui phản hồi tức thì)
    try {
      const { isCapcutTemplateRequest } = require(path.resolve(__dirname, '../../modules/events/capcutChui'));
      if (typeof isCapcutTemplateRequest === 'function' && isCapcutTemplateRequest(event.body)) {
        return false;
      }
    } catch (_) {}

    const sThreadID = String(event.threadID || '');
    const sSenderID = String(event.senderID || '');
    const sBotID = String(botID || '');

    // Không tự kích hoạt bởi chính bot
    if (sSenderID === sBotID) return false;

    // 2. Chat 1-1 riêng trong Inbox với Bot
    const isInbox = (sThreadID === sSenderID) || event.isGroup === false;
    if (isInbox) return true;

    // 3. Được tag / mention trực tiếp bot trong nhóm
    const mentions = event.mentions || {};
    const isBotMentioned = Object.keys(mentions).some(uid => String(uid) === sBotID);
    if (isBotMentioned) return true;

    // 4. Reply vào tin nhắn của bot trong nhóm
    const isReplyToBot = event.type === 'message_reply' &&
      event.messageReply &&
      String(event.messageReply.senderID) === sBotID;
    if (isReplyToBot) {
      try {
        const replyRouter = require('./routing/ReplyRouter');
        if (replyRouter.isLegacyCommandReply(event)) {
          return false; // Tuyệt đối không để AI can thiệp vào các reply của mini-game hay legacy command
        }
      } catch (_) {}
      return true;
    }

    return false;
  }

  /**
   * Làm sạch nội dung tin nhắn, loại bỏ tag bot
   * @param {string} body 
   * @param {object} mentions 
   * @param {string} botID 
   * @returns {string}
   */
  cleanMessageText(body, mentions = {}, botID) {
    let text = String(body || '');
    if (mentions && botID) {
      for (const [uid, name] of Object.entries(mentions)) {
        if (String(uid) === String(botID) && name) {
          const cleanName = String(name).trim().replace(/^@+/, '');
          if (!cleanName) continue;
          text = text.replace(new RegExp(`@${escapeRegex(cleanName)}(?=\\s|$|[,.!?:;])`, 'gi'), ' ');
          text = text.replace(new RegExp(`(^|\\s)${escapeRegex(cleanName)}(?=\\s|$|[,.!?:;])`, 'gi'), ' ');
        }
      }
    }
    return text.replace(/\s+/g, ' ').trim();
  }

  /**
   * Điểm tiếp nhận chính của Worker Message Dispatcher
   * @param {object} param0 
   */
  async handleIncomingMessage({ api, event, config, botID, prefix = '!' }) {
    try {
      const sThreadID = String(event.threadID);
      const sSenderID = String(event.senderID);
      const isInbox = (sThreadID === sSenderID) || event.isGroup === false;

      // 1. Kiểm tra điều kiện trigger
      if (!this.isTriggered({ event, prefix, botID })) {
        return false;
      }

      // 2. Kiểm tra hạn thuê bot nếu ở trong nhóm (bảo vệ quyền lợi hệ thống)
      if (!isInbox) {
        try {
          const { checkRentalStatus } = require(path.resolve(__dirname, '../../modules/utils/rental'));
          const adminList = Array.isArray(config?.adminIDs) ? config.adminIDs.map(String) : [];
          const isAdmin = adminList.includes(sSenderID) || sSenderID === String(botID);
          if (!isAdmin) {
            const isRented = await checkRentalStatus(sThreadID);
            if (!isRented) {
              return false; // Nhóm chưa thuê bot, im lặng không spam AI
            }
          }
        } catch (rentalErr) {
          logger.warn(`Lỗi kiểm tra rental trong AIGateway: ${rentalErr.message}`);
        }
      }

      // 3. Làm sạch text
      const cleanedText = this.cleanMessageText(event.body, event.mentions, botID);
      if (!cleanedText) {
        return false;
      }

      // 3b. Kiểm tra hạn mức tương tác AI (30 tin / 5h, VIP: 100 tin / 5h, Admin: không giới hạn)
      const aiRateLimiter = require(path.resolve(__dirname, './limits/AIRateLimiter'));
      const rateCheck = await aiRateLimiter.checkAndConsume({
        threadID: sThreadID,
        senderID: sSenderID,
        config,
        botID
      });

      if (!rateCheck.allowed) {
        if (rateCheck.shouldWarn && api && typeof api.sendMessage === 'function') {
          const vipTag = rateCheck.isVip ? ' [Nhóm VIP]' : '';
          const warnMsg = `⚠️ Bạn đã dùng hết hạn mức tin nhắn AI (${rateCheck.limit} tin / 5 tiếng)${vipTag}.\n⏳ Lượt mới sẽ hồi phục vào lúc ${rateCheck.recoveryTimeStr} (còn khoảng ${rateCheck.remainingTimeStr}).`;
          api.sendMessage(warnMsg, sThreadID, undefined, event.messageID);
        }
        return false;
      }

      // 4. Bật chỉ báo soạn tin nhắn (Typing Indicator)
      let stopTyping = null;
      if (api && typeof api.sendTypingIndicator === 'function') {
        try {
          stopTyping = api.sendTypingIndicator(sThreadID);
        } catch (_) {}
      }

      // 5. Đưa vào hàng đợi AgentQueue theo threadID để xử lý tuần tự
      let taskExecuted = false;
      try {
        await this.queue.enqueue({
          threadID: sThreadID,
          senderID: sSenderID,
          taskFn: async () => {
            taskExecuted = true;
            let result = null;
            try {
              result = await this.engine.processMessage({
                threadID: sThreadID,
                senderID: sSenderID,
                messageText: cleanedText,
                api,
                event,
                botID
              });
            } catch (engineErr) {
              // Hoàn lại lượt tin nhắn nếu bot gặp lỗi xử lý nội bộ
              await aiRateLimiter.rollback({ threadID: sThreadID, senderID: sSenderID });
              throw engineErr;
            }

            if (result && result.replyText && api && typeof api.sendMessage === 'function') {
              await new Promise((resolve) => {
                api.sendMessage(result.replyText, sThreadID, (err, info) => {
                  resolve(info);
                }, event.messageID);
              });
            }
            return result;
          },
          metadata: { messageID: event.messageID, text: cleanedText }
        });
      } catch (queueErr) {
        if (!taskExecuted) {
          await aiRateLimiter.rollback({ threadID: sThreadID, senderID: sSenderID });
        }
        if (typeof stopTyping === 'function') {
          try { stopTyping(); } catch (_) {}
        }
        throw queueErr;
      }

      return true;
    } catch (err) {
      logger.error('❌ [AIGateway] Lỗi xử lý tin nhắn AI (Error Boundary an toàn):', err);
      // Gửi thông báo lịch sự nếu có thể, tuyệt đối không làm crash worker
      try {
        if (api && typeof api.sendMessage === 'function') {
          api.sendMessage('Úi giời não tui vừa lag nhẹ mất tín hiệu rồi, bồ nhắn lại phát nữa coi sao nha! 💀', event.threadID, undefined, event.messageID);
        }
      } catch (_) {}
      return false;
    }
  }
}

function escapeRegex(string) {
  return String(string).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = new AIGateway();
