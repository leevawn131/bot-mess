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

    // 3. Tải lịch sử hội thoại gần đây (Short-term Conversation History)
    let history = [];
    try {
      const maxTurns = options.maxHistoryTurns || 8;
      const rawHistory = await conversationRepo.getRecentHistory(sBotID, sSenderID, maxTurns);
      if (Array.isArray(rawHistory)) {
        history = rawHistory.map(item => ({
          role: item.role === 'user' ? 'user' : 'assistant',
          content: String(item.content || '')
        }));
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
          if (affinity >= 70) relationshipInfo = 'Mối quan hệ: Rất thân thiết, quý mến nhau.';
          else if (affinity <= 30) relationshipInfo = 'Mối quan hệ: Hơi xa cách, cần lịch sự.';
          else relationshipInfo = 'Mối quan hệ: Bạn bè bình thường.';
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
   * Lưu tin nhắn vào lịch sử hội thoại (Short-term)
   */
  async recordConversation({ botID, senderID, role, content }) {
    try {
      await conversationRepo.addMessage(String(botID), String(senderID), role, content);
    } catch (err) {
      logger.warn(`Lỗi ghi lịch sử hội thoại: ${err.message}`);
    }
  }
}

module.exports = new ContextBuilder();
