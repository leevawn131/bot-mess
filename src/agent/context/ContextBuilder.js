const path = require('path');
const LayaPersona = require('../personas/LayaPersona');
const memoryService = require(path.resolve(__dirname, '../../services/MemoryService'));
const conversationRepo = require(path.resolve(__dirname, '../../repositories/ConversationRepository'));
const userRepo = require(path.resolve(__dirname, '../../repositories/UserRepository'));
const relationshipService = require(path.resolve(__dirname, '../../services/RelationshipService'));
const { execute } = require(path.resolve(__dirname, '../../../modules/utils/database'));
const logger = require(path.resolve(__dirname, '../../utils/logger'));

class ContextBuilder {
  constructor(options = {}) {
    this.defaultPersona = options.defaultPersona || LayaPersona;
  }

  /**
   * Xây dựng ngữ cảnh cô lập theo từng user và từng thread
   * @param {object} param0 
   * @returns {Promise<{ systemPrompt: string, history: Array, userProfile: object, characterName: string }>}
   */
  async buildContext({ threadID, senderID, botID, messageText = '', event = {}, options = {} }) {
    const sThreadID = String(threadID || '');
    const sSenderID = String(senderID || '');
    const sBotID = String(botID || 'bot_ai');
    const isInbox = (sThreadID === sSenderID);

    // 1. Tải hồ sơ người dùng & Số dư thực tế (User Profile & Real-Time Balance Isolation)
    let userProfile = null;
    let realTimeCredits = 0;
    try {
      userProfile = await userRepo.findByUserUid(sSenderID);

      // Luôn truy vấn thông tin mới nhất và số dư thực tế từ messenger_users
      const userRows = await execute(
        'SELECT name, credits FROM messenger_users WHERE thread_id = ? AND psid = ? LIMIT 1',
        [sThreadID, sSenderID]
      );
      if (userRows && userRows.length > 0) {
        realTimeCredits = Number(userRows[0].credits) || 0;
        if (userRows[0].name) {
          if (!userProfile) {
            userProfile = await userRepo.create({
              user_uid: sSenderID,
              nickname: userRows[0].name,
              language: 'vi'
            });
          } else {
            userProfile.nickname = userRows[0].name;
          }
        }
      }

      if (!userProfile) {
        userProfile = await userRepo.create({
          user_uid: sSenderID,
          nickname: 'Bạn',
          language: 'vi'
        });
      }
    } catch (uErr) {
      logger.warn(`Lỗi tải userProfile trong ContextBuilder: ${uErr.message}`);
      userProfile = { nickname: 'Bạn', user_uid: sSenderID };
    }

    // 2. Tải ký ức dài hạn liên quan (Long-term Memory Isolation - CHỈ query theo sSenderID)
    let relevantMemories = [];
    try {
      if (messageText && typeof memoryService.search === 'function') {
        relevantMemories = await memoryService.search(sSenderID, messageText, 3);
      }
    } catch (mErr) {
      logger.warn(`Lỗi tìm kiếm memory trong ContextBuilder: ${mErr.message}`);
    }

    // 3. Tải lịch sử hội thoại gần đây (Short-term Conversation History với Session Timeout 30 phút)
    let history = [];
    try {
      const maxTurns = options.maxHistoryTurns || 8;
      const maxAgeMs = options.maxHistoryAgeMs ?? (30 * 60 * 1000);
      const rawHistory = await conversationRepo.getRecentHistory(sBotID, sSenderID, maxTurns, maxAgeMs, sThreadID);
      if (Array.isArray(rawHistory)) {
        const maxTurnChars = options.maxHistoryTurnChars || 600;
        history = rawHistory.map(item => {
          const text = String(item.content || '');
          return {
            role: item.role === 'user' ? 'user' : 'assistant',
            content: text.length > maxTurnChars ? `${text.slice(0, maxTurnChars)}…` : text
          };
        });
      }
    } catch (hErr) {
      logger.warn(`Lỗi tải lịch sử hội thoại trong ContextBuilder: ${hErr.message}`);
    }

    // 4. Tải trạng thái quan hệ
    let relationshipInfo = '';
    try {
      if (typeof relationshipService.load === 'function') {
        const rel = await relationshipService.load(sBotID, sSenderID);
        if (rel) {
          const affinity = rel.affinity ?? 50;
          if (affinity >= 70) relationshipInfo = 'Mối quan hệ: Cạ cứng cực thân, tha hồ cà khịa mặn, thả miếng bựa 16+ và xưng hô thoải mái.';
          else if (affinity <= 30) relationshipInfo = 'Mối quan hệ: Chưa thân lắm, vẫn vui tính cà khịa nhẹ cho tự nhiên nhưng đừng quá trớn.';
          else relationshipInfo = 'Mối quan hệ: Bạn bè cùng hội trong nhóm, nói chuyện bựa vui, mặn mòi và bắt sóng nhanh.';
        }
      }
    } catch (_) {}

    // 5. Tải thông tin thread (nếu là nhóm)
    let threadContext = '';
    if (!isInbox) {
      try {
        const threadRows = await execute('SELECT thread_name FROM thread_info_cache WHERE thread_id = ?', [sThreadID]);
        const threadName = threadRows?.[0]?.thread_name || `Nhóm #${sThreadID.slice(-4)}`;
        threadContext = `[THÔNG TIN NHÓM CHAT]\n- Tên nhóm: ${threadName}\n- Không gian: Nhóm trò chuyện chung`;
      } catch (_) {}
    }

    // 5.1 Thông tin tag/mention trong tin nhắn hiện tại
    let mentionsSection = '';
    if (event?.mentions && typeof event.mentions === 'object') {
      const tagList = Object.entries(event.mentions)
        .filter(([uid]) => String(uid) !== sBotID)
        .map(([uid, name]) => `- Tên: "${name}", UID: "${uid}"`);
      if (tagList.length > 0) {
        mentionsSection = `[THÀNH VIÊN ĐƯỢC TAG/MENTION TRONG TIN NHẮN HIỆN TẠI]\n${tagList.join('\n')}\n*QUAN TRỌNG: Khi gọi tool hành động liên quan tới thành viên (như transfer_money), hãy truyền thẳng UID của người được tag vào tham số recipient để đảm bảo độ chính xác tuyệt đối, tránh nhầm lẫn khi trùng tên.*`;
      }
    }

    // 5.2 Ngữ cảnh tin nhắn đang được Reply (khi người dùng bấm Trả lời tin nhắn)
    let replyContextSection = '';
    if (event?.messageReply && event.messageReply.body) {
      const rawReply = String(event.messageReply.body).trim();
      const repliedBody = rawReply.length > 300 ? `${rawReply.slice(0, 300)}…` : rawReply;
      const isRepliedToBot = String(event.messageReply.senderID) === sBotID;
      replyContextSection = `[NGỮ CẢNH TIN NHẮN ĐANG ĐƯỢC TRẢ LỜI / REPLY]\n` +
        `- Người gửi tin nhắn gốc: ${isRepliedToBot ? 'Bot (Chính bạn)' : 'Thành viên trong nhóm'}\n` +
        `- Nội dung tin nhắn gốc: "${repliedBody}"\n` +
        `*Lưu ý: Phản hồi đúng ngữ cảnh tin nhắn được reply bằng giọng bựa vui, cà khịa duyên dáng; nếu là kết quả minigame mà người dùng thả emoji/than thở thì khịa hoặc chia vui đúng theo kết quả ván đó, không gọi tool.*`;
    }

    // 6. Ghép thành System Prompt hoàn chỉnh
    const memorySection = relevantMemories.length > 0
      ? `[KÝ ỨC VỀ NGƯỜI DÙNG HIỆN TẠI]\n${relevantMemories.map(m => `- ${m.content}`).join('\n')}`
      : '';

    const balanceInfo = `- Số dư ví hiện tại: ${realTimeCredits.toLocaleString('vi-VN')} xu (Dữ liệu thời gian thực)`;

    const userSection = [
      `[NGƯỜI DÙNG HIỆN TẠI]`,
      `- Tên/Biệt danh: ${userProfile.nickname || 'Bạn'}`,
      `- UID: ${sSenderID}`,
      balanceInfo,
      relationshipInfo
    ].filter(Boolean).join('\n');

    const fullSystemPrompt = [
      this.defaultPersona.systemPrompt,
      threadContext,
      userSection,
      mentionsSection,
      replyContextSection,
      memorySection
    ].filter(Boolean).join('\n\n');

    return {
      systemPrompt: fullSystemPrompt,
      history,
      userProfile,
      characterName: this.defaultPersona.name
    };
  }

  /**
   * Lưu tin nhắn vào lịch sử hội thoại (Short-term, cô lập theo threadID)
   */
  async recordConversation({ botID, threadID, senderID, role, content }) {
    try {
      const scopedThread = threadID !== undefined && threadID !== null ? String(threadID) : null;
      await conversationRepo.addMessage(String(botID), String(senderID), role, content, scopedThread);
    } catch (err) {
      logger.warn(`Lỗi ghi lịch sử hội thoại: ${err.message}`);
    }
  }
}

module.exports = new ContextBuilder();
