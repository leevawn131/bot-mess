const path = require('path');
const { PolicyEngine, RiskLevels } = require('../policy/PolicyEngine');
const { execute } = require(path.resolve(__dirname, '../../../modules/utils/database'));
const { isAdminBot } = require(path.resolve(__dirname, '../../../modules/utils/checkPermission'));
const memoryService = require(path.resolve(__dirname, '../../services/MemoryService'));
const musicService = require(path.resolve(__dirname, '../../services/MusicService'));
const confirmationManager = require('../ConfirmationManager');
const economyTransferService = require(path.resolve(__dirname, '../../services/EconomyTransferService'));
const logger = require(path.resolve(__dirname, '../../utils/logger'));

/**
 * Xóa dấu tiếng Việt và chuẩn hóa ký tự để tìm kiếm không dấu
 */
function removeVietnameseTones(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

/**
 * Bộ so khớp thông minh tên thành viên tiếng Việt:
 * Khớp chính xác 100% -> Khớp từng từ trong tên (tên đệm, tên chính) -> Khớp chuỗi con
 */
function matchUsersByName(users, targetName) {
  const rawTarget = String(targetName || '').trim().normalize('NFC');
  const targetLower = rawTarget.toLowerCase();
  const targetUnaccented = removeVietnameseTones(rawTarget);

  if (!targetLower || !Array.isArray(users)) return [];

  // 1. Khớp chính xác 100% tên (có dấu hoặc không dấu)
  const exact = users.filter(u => {
    const uName = String(u.name || '').trim().normalize('NFC');
    return uName.toLowerCase() === targetLower || removeVietnameseTones(uName) === targetUnaccented;
  });
  if (exact.length > 0) return exact;

  // 2. Khớp theo từng từ ngữ trong tên (ví dụ: 'Việt' khớp 'Phan Trọng Việt')
  const wordMatches = users.filter(u => {
    const uName = String(u.name || '').trim().normalize('NFC');
    const words = uName.toLowerCase().split(/\s+/);
    const unaccentedWords = removeVietnameseTones(uName).split(/\s+/);
    return words.includes(targetLower) || unaccentedWords.includes(targetUnaccented);
  });
  if (wordMatches.length > 0) return wordMatches;

  // 3. Khớp chuỗi con (substring)
  return users.filter(u => {
    const uName = String(u.name || '').trim().normalize('NFC');
    return uName.toLowerCase().includes(targetLower) || removeVietnameseTones(uName).includes(targetUnaccented);
  });
}

/**
 * Phân tích số tiền linh hoạt: hỗ trợ cả số thường lẫn định dạng tiếng Việt (50k, 50.000, 1,5tr, 50,000)
 */
function parseAmount(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? Math.floor(val) : 0;
  const str = String(val || '').trim().toLowerCase();
  const match = str.match(/^([\d.,]+)\s*([kmb]|tr|triệu|trieu|nghìn|nghin|ngàn|ngan|tỷ|ty)?$/i);
  if (!match) return Math.floor(Number(str) || 0);
  let numStr = match[1];
  if (/^\d{1,3}(\.\d{3})+$/.test(numStr)) {
    numStr = numStr.replace(/\./g, '');
  } else if (/^\d{1,3}(,\d{3})+$/.test(numStr)) {
    numStr = numStr.replace(/,/g, '');
  } else if (/^\d+,\d+$/.test(numStr)) {
    numStr = numStr.replace(',', '.');
  } else {
    numStr = numStr.replace(/,/g, '');
  }
  let num = parseFloat(numStr);
  if (Number.isNaN(num)) return 0;
  const unit = match[2]?.toLowerCase();
  if (unit === 'k' || unit === 'nghìn' || unit === 'nghin' || unit === 'ngàn' || unit === 'ngan') num *= 1000;
  else if (unit === 'm' || unit === 'tr' || unit === 'triệu' || unit === 'trieu') num *= 1000000;
  else if (unit === 'b' || unit === 'tỷ' || unit === 'ty') num *= 1000000000;
  return Math.floor(num) || 0;
}

const GROUP_ONLY_TOOLS = new Set(['get_group_info', 'search_user', 'transfer_money', 'kick_member']);

class ToolRegistry {
  constructor() {
    this.tools = new Map();
    this.policyEngine = PolicyEngine;
    this.registerDefaultTools();
  }

  /**
   * Đăng ký một tool mới vào Registry
   */
  registerTool(toolDefinition) {
    if (!toolDefinition.name || typeof toolDefinition.executor !== 'function') {
      throw new Error(`Tool definition không hợp lệ: thiếu name hoặc executor`);
    }
    this.tools.set(toolDefinition.name, toolDefinition);
    logger.info(`🔧 [ToolRegistry] Đã đăng ký tool: ${toolDefinition.name} (Risk: ${toolDefinition.riskLevel || 'LOW'})`);
  }

  /**
   * Lấy danh sách schema định nghĩa công cụ để gửi tới LLM
   */
  getDefinitions({ threadID, senderID } = {}) {
    const isInbox = Boolean(threadID && senderID && String(threadID) === String(senderID));
    const list = [];
    for (const tool of this.tools.values()) {
      if (isInbox && GROUP_ONLY_TOOLS.has(tool.name)) continue;
      list.push({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.schema || { type: 'object', properties: {} }
        }
      });
    }
    return list;
  }

  /**
   * Thực thi một tool theo đúng pipeline an toàn:
   * Validation -> Policy -> Permission -> Confirmation Check -> Execution
   */
  async executeTool({ name, args = {}, threadID, senderID, api, event, botID }) {
    const tool = this.tools.get(name);
    if (!tool) {
      return { success: false, error: `Công cụ "${name}" không tồn tại trong hệ thống.` };
    }

    // 1. Schema Validation
    const validation = this.policyEngine.validateArgs(tool.schema, args);
    if (!validation.valid) {
      return { success: false, error: validation.error };
    }

    // 2. Policy & Permission Evaluation
    const policyResult = await this.policyEngine.evaluateToolCall({
      tool,
      threadID,
      senderID,
      api,
      args
    });

    if (!policyResult.allowed) {
      return { success: false, error: policyResult.reason };
    }

    // 3. Thực thi tool
    try {
      const result = await tool.executor({
        args,
        threadID,
        senderID,
        api,
        event,
        botID
      });
      return { success: true, tool: name, requiresConfirmation: Boolean(tool.requiresConfirmation), ...result };
    } catch (err) {
      logger.error(`❌ [ToolRegistry] Lỗi khi thực thi tool ${name}:`, err);
      return { success: false, tool: name, error: err.message || 'Lỗi không xác định khi thực thi công cụ' };
    }
  }

  /**
   * Đăng ký sẵn danh sách các công cụ nền tảng an toàn
   */
  registerDefaultTools() {
    // 1. Tool: Tra cứu số dư ví (check_balance)
    this.registerTool({
      name: 'check_balance',
      description: 'Kiểm tra số dư tiền xu, cấp độ và thể lực hiện tại của người dùng trong nhóm chat. Hãy gọi công cụ này khi người dùng muốn biết số tiền/xu của họ, kiểm tra ví, tài khoản hoặc xem cấp độ.',
      riskLevel: RiskLevels.LOW,
      schema: {
        type: 'object',
        properties: {},
        required: []
      },
      executor: async ({ threadID, senderID }) => {
        const rows = await execute(
          'SELECT credits, level, energy, max_energy FROM messenger_users WHERE thread_id = ? AND psid = ?',
          [String(threadID), String(senderID)]
        );
        const credits = Number(rows?.[0]?.credits || 0);
        const level = Number(rows?.[0]?.level || 1);
        const energy = Number(rows?.[0]?.energy || 100);
        return {
          credits,
          level,
          energy,
          message: `Số dư của bạn là ${credits.toLocaleString('vi-VN')} xu (Cấp độ: ${level}, Thể lực: ${energy}).`
        };
      }
    });

    // 2. Tool: Tra cứu thông tin nhóm (get_group_info)
    this.registerTool({
      name: 'get_group_info',
      description: 'Lấy thông tin tổng quan của nhóm chat hiện tại (tên nhóm, số lượng thành viên). Hãy gọi công cụ này khi người dùng hỏi về tên nhóm, số lượng thành viên hoặc thông tin chung của box chat.',
      riskLevel: RiskLevels.LOW,
      schema: {
        type: 'object',
        properties: {},
        required: []
      },
      executor: async ({ threadID }) => {
        const rows = await execute(
          'SELECT thread_name FROM thread_info_cache WHERE thread_id = ?',
          [String(threadID)]
        );
        const countRows = await execute(
          'SELECT COUNT(*) AS total FROM messenger_users WHERE thread_id = ?',
          [String(threadID)]
        );
        const threadName = rows?.[0]?.thread_name || `Box #${String(threadID).slice(-4)}`;
        const memberCount = countRows?.[0]?.total || 0;
        return {
          threadName,
          participantCount: memberCount,
          threadID: String(threadID)
        };
      }
    });

    // 3. Tool: Tìm kiếm thành viên theo tên (search_user)
    this.registerTool({
      name: 'search_user',
      description: 'Tìm kiếm người dùng hoặc bạn bè trong nhóm theo tên để lấy UID hoặc tra cứu thông tin thành viên.',
      riskLevel: RiskLevels.LOW,
      schema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Tên người dùng cần tìm kiếm' }
        },
        required: ['query']
      },
      executor: async ({ threadID, args }) => {
        const query = String(args.query || args.name || args.username || '').trim();
        const allThreadUsers = await execute(
          'SELECT psid, name FROM messenger_users WHERE thread_id = ? AND name IS NOT NULL AND name != ""',
          [String(threadID)]
        );
        const matches = matchUsersByName(allThreadUsers, query);
        return {
          matches: matches.slice(0, 5)
        };
      }
    });

    // 4. Tool: Ghi nhớ thông tin người dùng (remember_memory)
    this.registerTool({
      name: 'remember_memory',
      description: 'Ghi nhớ sở thích, sự thật, hoặc thông tin cá nhân của người dùng vào bộ nhớ dài hạn. Hãy gọi công cụ này khi người dùng bảo bạn nhớ một điều gì đó về họ hoặc chia sẻ thông tin riêng tư cần ghi nhớ.',
      riskLevel: RiskLevels.LOW,
      schema: {
        type: 'object',
        properties: {
          fact: { type: 'string', description: 'Nội dung thông tin cần ghi nhớ' }
        },
        required: ['fact']
      },
      executor: async ({ senderID, args }) => {
        const socialDb = require(path.resolve(__dirname, '../../database/database'));
        if (!socialDb.db) await socialDb.init();
        const content = String(args.fact || args.content || args.memory || args.info || '').trim();
        await memoryService.remember(String(senderID), {
          content,
          type: 'Fact',
          importance: 0.8
        });
        return {
          remembered: true,
          fact: content
        };
      }
    });

    // 5. Tool: Phát nhạc (play_music)
    this.registerTool({
      name: 'play_music',
      description: 'Tìm kiếm và phát nhạc/bài hát trực tiếp vào nhóm chat qua YouTube dưới dạng file âm thanh MP3. Hãy gọi công cụ này khi người dùng muốn nghe nhạc, phát bài hát, bật bài hát.',
      riskLevel: RiskLevels.LOW,
      schema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Tên bài hát hoặc link YouTube cần bật' }
        },
        required: ['query']
      },
      executor: async ({ threadID, senderID, api, event, args }) => {
        const query = String(args.query || args.songName || args.song || args.title || args.name || '').trim();
        return await musicService.playMusicNatural({
          api,
          threadID,
          senderID,
          query,
          messageID: event?.messageID
        });
      }
    });

    // Đăng ký sẵn Executor thực thi chuyển tiền khi người dùng bấm xác nhận (an toàn cả sau khi bot vừa restart)
    confirmationManager.registerExecutor('transfer_money', async (record, confirmApi, confirmEvent) => {
      const res = await economyTransferService.executeTransfer({
        threadID: record.threadID,
        senderID: record.userID,
        targetID: record.payload.targetID,
        amount: record.payload.amount,
        targetName: record.payload.targetName
      });

      if (confirmApi && typeof confirmApi.sendMessage === 'function') {
        confirmApi.sendMessage(
          `✅ Giao dịch chuyển tiền hoàn tất!\n` +
          `💸 Đã chuyển: ${Number(record.payload.amount).toLocaleString('vi-VN')} xu cho ${record.payload.targetName}\n` +
          `💰 Số dư hiện tại của bạn: ${Number(res.newSenderBalance).toLocaleString('vi-VN')} xu`,
          record.threadID,
          undefined,
          confirmEvent?.messageID
        );
      }

      return res;
    });

    // 6. Tool: Chuyển tiền (transfer_money) - Rủi ro cao, bắt buộc qua ConfirmationManager
    this.registerTool({
      name: 'transfer_money',
      description: 'Chuyển tiền xu cho thành viên khác trong nhóm (tự động kiểm tra số dư và gửi xác nhận).',
      riskLevel: RiskLevels.HIGH,
      requiresConfirmation: true,
      schema: {
        type: 'object',
        properties: {
          recipient: { type: 'string', description: 'UID hoặc tên người nhận (ưu tiên UID nếu có tag)' },
          amount: { type: 'number', description: 'Số xu nguyên dương cần chuyển (k=1000, tr/triệu/m=1000000, tỷ/b=1000000000; chú ý "tr" là triệu, không phải trillion).' }
        },
        required: ['recipient', 'amount']
      },
      executor: async ({ threadID, senderID, api, event, args, botID }) => {
        const sThreadID = String(threadID);
        const sSenderID = String(senderID);
        let amount = parseAmount(args.amount || args.money || args.credits);

        // Sanity Check: Nếu LLM bị ảo giác nhân nhầm "tr" (triệu) thành 10^9 (tỷ/trillion)
        const msgText = String(event?.body || '').toLowerCase();
        const trMatch = msgText.match(/\b(\d+)\s*(?:tr|triệu|trieu)\b/i);
        if (trMatch) {
          const expectedTr = parseInt(trMatch[1], 10) * 1000000;
          if (amount === expectedTr * 1000) {
            logger.warn(`🔧 [ToolRegistry] Tự động sửa lỗi LLM nhân nhầm "tr" thành tỷ: ${amount} -> ${expectedTr}`);
            amount = expectedTr;
          }
        }
        const kMatch = msgText.match(/\b(\d+)\s*(?:k|nghìn|nghin|ngàn|ngan)\b/i);
        if (kMatch) {
          const expectedK = parseInt(kMatch[1], 10) * 1000;
          if (amount === expectedK * 1000) {
            logger.warn(`🔧 [ToolRegistry] Tự động sửa lỗi LLM nhân nhầm "k" thành triệu: ${amount} -> ${expectedK}`);
            amount = expectedK;
          }
        }

        // 1. Tìm UID của người nhận
        let targetID = args.receiver_uid || args.targetID || args.target_uid || args.uid || null;
        let targetName = String(args.recipient || args.receiver_name || args.to || args.receiver || args.user || '').trim();
        let isDirect = Boolean(targetID);

        // 1.1 Nếu người dùng hoặc AI nhập thẳng UID (8 - 25 chữ số)
        if (!targetID && /^\d{8,25}$/.test(targetName)) {
          targetID = targetName;
          isDirect = true;
        }

        if (targetID) {
          const userRows = await execute(
            'SELECT name FROM messenger_users WHERE thread_id = ? AND psid = ? LIMIT 1',
            [sThreadID, targetID]
          );
          if (userRows && userRows.length > 0 && userRows[0].name) {
            targetName = userRows[0].name;
          }
        }

        // 1.2 Ưu tiên trích xuất UID từ tag/mention thật của Facebook trong tin nhắn (nếu có)
        const sBotID = String(botID || global.botID || api?.getCurrentUserID?.() || '');
        if (!targetID && event && event.mentions && typeof event.mentions === 'object') {
          const mentionEntries = Object.entries(event.mentions).filter(([uid]) => String(uid) !== sBotID && String(uid) !== sSenderID);

          if (mentionEntries.length === 1) {
            targetID = String(mentionEntries[0][0]);
            targetName = String(mentionEntries[0][1] || '').replace(/^@+/, '').trim() || targetName;
            isDirect = true;
          } else if (mentionEntries.length > 1) {
            const cleanQuery = targetName.replace(/^@+/, '').toLowerCase();
            const matched = mentionEntries.find(([uid, name]) =>
              String(name).toLowerCase().includes(cleanQuery) || cleanQuery.includes(String(name).toLowerCase())
            );
            if (matched) {
              targetID = String(matched[0]);
              targetName = String(matched[1]).replace(/^@+/, '').trim();
              isDirect = true;
            }
          }
        }

        // 1.3 Nếu không có tag và không phải UID, tìm kiếm theo tên trong SQLite bằng bộ so khớp thông minh
        if (!targetID) {
          const cleanName = targetName
            .replace(/^@+/, '')
            .replace(/^(cho|tới|qua|tang|tặng)\s+/i, '')
            .trim();

          const selfPronouns = ['tui', 'tao', 'tôi', 'mình', 'minh', 'em', 'tớ', 'me', 'self', 'myself', 'user', 'bot'];
          if (selfPronouns.includes(cleanName.toLowerCase())) {
            throw new Error('Bot không thể tự in tiền để phát cho bạn, và bạn cũng không thể tự chuyển tiền cho chính mình.');
          }

          const allThreadUsers = await execute(
            'SELECT psid, name FROM messenger_users WHERE thread_id = ? AND name IS NOT NULL AND name != ""',
            [sThreadID]
          );

          let searchRows = matchUsersByName(allThreadUsers, cleanName);

          // Nếu chưa có trong nhóm hiện tại, mở rộng tìm kiếm trong toàn bộ người dùng của bot
          if (searchRows.length === 0) {
            const allUsers = await execute(
              'SELECT psid, name FROM messenger_users WHERE name IS NOT NULL AND name != "" GROUP BY psid'
            );
            searchRows = matchUsersByName(allUsers, cleanName);
          }

          if (!searchRows || searchRows.length === 0) {
            throw new Error(`Không tìm thấy người dùng nào tên "${cleanName}" trong nhóm chat.`);
          }

          if (searchRows.length > 1) {
            // Kiểm tra xem có ai khớp 100% tên không
            const targetLower = cleanName.toLowerCase().normalize('NFC');
            const exactMatches = searchRows.filter(r => String(r.name || '').toLowerCase().normalize('NFC') === targetLower);
            if (exactMatches.length === 1) {
              targetID = exactMatches[0].psid;
              targetName = exactMatches[0].name;
            } else {
              // Có nhiều người trùng tên trong cùng một nhóm -> Chặn chuyển nhầm, yêu cầu tag hoặc nhập UID
              const candidateList = searchRows.slice(0, 5).map(r => `• ${r.name} (UID: ${r.psid})`).join('\n');
              throw new Error(
                `Phát hiện có ${searchRows.length} thành viên cùng có tên liên quan tới "${cleanName}" trong nhóm!\n` +
                `Để đảm bảo an toàn không chuyển nhầm tiền, bạn vui lòng tag (@) trực tiếp người nhận hoặc chuyển theo UID:\n${candidateList}`
              );
            }
          } else {
            targetID = searchRows[0].psid;
            targetName = searchRows[0].name;
          }
        }

        if (!targetID) {
          throw new Error(`Không thể xác định UID của người nhận "${args.recipient}". Vui lòng tag (@) trực tiếp người nhận.`);
        }

        // 2. Validate nhanh trước khi gửi prompt xác nhận
        const val = await economyTransferService.validateTransfer({
          threadID: sThreadID,
          senderID: sSenderID,
          targetID,
          amount
        });

        if (!val.allowed) {
          throw new Error(val.message);
        }

        // 3. Tạo yêu cầu xác nhận qua ConfirmationManager
        const taxAmount = val.taxAmount;
        const totalDebit = val.totalDebit;
        let promptText;
        if (isDirect) {
          // Lấy được UID trực tiếp (từ tag thật của Facebook hoặc người dùng gõ thẳng UID)
          promptText = `✅ Yêu cầu chuyển ${amount.toLocaleString('vi-VN')} xu cho ${targetName} đã được gửi.\n` +
            `Vui lòng xác nhận bằng cách trả lời "Xác nhận" trong tin nhắn này để hoàn tất giao dịch.`;
        } else {
          // Không có tag thật (gõ text chay @Tên hoặc tìm kiếm gần đúng trong DB): Bảng cảnh báo chi tiết
          promptText = `⚠️ **XÁC NHẬN GIAO DỊCH CHUYỂN TIỀN**\n` +
            `👤 Người nhận: ${targetName} (UID: ${targetID})\n` +
            `💰 Số tiền chuyển: ${amount.toLocaleString('vi-VN')} xu\n` +
            `🧾 Phí chuyển (2%): ${taxAmount.toLocaleString('vi-VN')} xu\n` +
            `💸 Tổng trừ: ${totalDebit.toLocaleString('vi-VN')} xu\n` +
            `━━━━━━━━━━━━━\n` +
            `👉 Hãy **Reply tin nhắn này** với nội dung: "Đồng ý" hoặc "Xác nhận" trong vòng 60 giây để hoàn tất giao dịch.`;
        }

        const confReq = await confirmationManager.requestConfirmation({
          threadID: sThreadID,
          userID: sSenderID,
          actionType: 'transfer_money',
          payload: { targetID, targetName, amount, totalDebit },
          promptMessage: promptText,
          api,
          replyToMessageID: event?.messageID,
          ttlSeconds: 60
        });

        return {
          requiresConfirmation: true,
          status: 'PENDING_CONFIRMATION',
          confirmId: confReq.confirmId,
          message: `Đã gửi yêu cầu xác nhận chuyển ${amount.toLocaleString('vi-VN')} xu cho ${targetName}.`
        };
      }
    });

    // Đăng ký sẵn Executor thực thi kick_member khi Quản trị viên xác nhận 2 bước (SEC-05: bảo toàn 100% ví/bank/tài sản/nợ)
    confirmationManager.registerExecutor('kick_member', async (record, confirmApi, confirmEvent) => {
      const sThreadID = String(record.threadID);
      const sSenderID = String(record.userID);
      const targetID = String(record.payload.targetID);
      const targetName = String(record.payload.targetName || targetID);
      const reason = String(record.payload.reason || '').trim();
      const sBotID = String(record.payload.botID || global.botID || confirmApi?.getCurrentUserID?.() || '');

      // Re-validate quyền hạn trực tiếp tại thời điểm xác nhận
      const threadRows = await execute(
        'SELECT is_group, admin_ids FROM thread_info_cache WHERE thread_id = ?',
        [sThreadID]
      );
      if (!threadRows || threadRows.length === 0 || threadRows[0].is_group === 0) {
        throw new Error('Nhóm chat không hợp lệ để thực hiện kick.');
      }

      let adminIds = [];
      try {
        const parsed = JSON.parse(threadRows[0].admin_ids || '[]');
        if (Array.isArray(parsed)) {
          adminIds = parsed.map(item => String(item?.id || item || '').trim()).filter(Boolean);
        }
      } catch (_) {}

      const isBotAdmin = isAdminBot(sSenderID, confirmApi);
      const isGroupAdmin = adminIds.includes(sSenderID);
      let isRenter = false;
      try {
        const renterRows = await execute('SELECT renter_id FROM rented_groups WHERE thread_id = ?', [sThreadID]);
        if (renterRows && renterRows.length > 0 && String(renterRows[0].renter_id) === sSenderID) {
          isRenter = true;
        }
      } catch (_) {}

      if (!isGroupAdmin && !isBotAdmin && !isRenter) {
        throw new Error('Quyền Quản trị viên của bạn đã thay đổi, không thể thực hiện kick.');
      }
      if (!adminIds.includes(sBotID)) {
        throw new Error('Bot hiện không còn quyền Quản trị viên trong nhóm.');
      }
      if (targetID === sBotID || targetID === sSenderID || isAdminBot(targetID, confirmApi) || adminIds.includes(targetID)) {
        throw new Error(`Không thể kick ${targetName} do đối tượng thuộc diện bảo vệ (Admin/QTV/Bot).`);
      }

      const kickFn = confirmApi?.removeUserFromGroup || confirmApi?.removeParticipant || confirmApi?.removeUser;
      if (typeof kickFn !== 'function') {
        throw new Error('Hệ thống hiện tại không tìm thấy API xóa thành viên khỏi nhóm trên thư viện FCA.');
      }

      await new Promise((resolve, reject) => {
        let settled = false;
        const done = (err) => {
          if (settled) return;
          settled = true;
          if (err) return reject(new Error('Lỗi từ Facebook khi xóa thành viên: ' + (err.message || err.error || err)));
          resolve();
        };
        try {
          const maybePromise = kickFn.call(confirmApi, targetID, sThreadID, done);
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.then(() => done(null)).catch(done);
          }
        } catch (err) {
          done(err);
        }
      });

      // TUYỆT ĐỐI KHÔNG xóa bản ghi messenger_users, bank_accounts, bank_loans hay user_inventory (SEC-05)
      const reasonMsg = reason ? `\n📌 Lý do: ${reason}` : '';
      const successMsg = `👞 Đã kick thành viên ${targetName} (UID: ${targetID}) ra khỏi nhóm chat.${reasonMsg}`;

      if (confirmApi && typeof confirmApi.sendMessage === 'function') {
        confirmApi.sendMessage(successMsg, sThreadID, undefined, confirmEvent?.messageID);
      }

      return {
        success: true,
        kicked: true,
        targetID,
        targetName,
        message: successMsg
      };
    });

    // 7. Tool: Kick thành viên ra khỏi nhóm (kick_member) - Rủi ro cao, bắt buộc xác nhận 2 bước
    this.registerTool({
      name: 'kick_member',
      description: 'Kick (xóa) một thành viên ra khỏi nhóm chat (yêu cầu QTV xác nhận 2 bước). Quyền hạn của người yêu cầu và quyền QTV của bot được kiểm tra trực tiếp từ SQLite.',
      riskLevel: RiskLevels.HIGH,
      requiresConfirmation: true,
      schema: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'Tên hoặc UID của thành viên cần kick ra khỏi nhóm (nếu người dùng tag ai đó, ưu tiên dùng UID hoặc tên người được tag)' },
          reason: { type: 'string', description: 'Lý do kick thành viên (tùy chọn)' }
        },
        required: ['target']
      },
      executor: async ({ threadID, senderID, api, event, args, botID }) => {
        const sThreadID = String(threadID);
        const sSenderID = String(senderID);
        const sBotID = String(botID || global.botID || api?.getCurrentUserID?.() || '');

        // 1. Kiểm tra nhóm chat và quyền hạn TRỰC TIẾP TỪ DATABASE (SQLite)
        const threadRows = await execute(
          'SELECT is_group, admin_ids FROM thread_info_cache WHERE thread_id = ?',
          [sThreadID]
        );

        if (!threadRows || threadRows.length === 0 || threadRows[0].is_group === 0) {
          throw new Error('Lệnh kick chỉ có thể sử dụng trong nhóm chat!');
        }

        // 1.1 Lấy danh sách Admin ID từ database SQLite
        let adminIds = [];
        try {
          const parsed = JSON.parse(threadRows[0].admin_ids || '[]');
          if (Array.isArray(parsed)) {
            adminIds = parsed.map(item => String(item?.id || item || '').trim()).filter(Boolean);
          }
        } catch (_) {}

        // 1.2 Kiểm tra quyền của người yêu cầu (Sender) TRỰC TIẾP TRONG DATABASE & HỆ THỐNG
        const isBotAdmin = isAdminBot(sSenderID, api);
        const isGroupAdmin = adminIds.includes(sSenderID);

        // Kiểm tra người thuê bot từ database
        let isRenter = false;
        try {
          const renterRows = await execute('SELECT renter_id FROM rented_groups WHERE thread_id = ?', [sThreadID]);
          if (renterRows && renterRows.length > 0 && String(renterRows[0].renter_id) === sSenderID) {
            isRenter = true;
          }
        } catch (_) {}

        if (!isGroupAdmin && !isBotAdmin && !isRenter) {
          throw new Error('Bạn không có quyền kick thành viên! Hệ thống kiểm tra trực tiếp từ Database xác nhận chỉ Quản trị viên (QTV) của nhóm hoặc Admin Bot mới được sử dụng tính năng này.');
        }

        // 1.3 Kiểm tra quyền QTV của Bot trong Database
        if (!adminIds.includes(sBotID)) {
          throw new Error('Bot hiện tại chưa có quyền Quản trị viên (QTV) trong nhóm nên không thể xóa thành viên. Vui lòng cấp quyền QTV cho bot trước!');
        }

        // 2. Xác định thành viên cần kick
        let rawTarget = String(args.target || args.user || args.member || args.uid || args.name || '').trim();
        let targetID = null;
        let targetName = rawTarget;

        // 2.1 Nếu truyền thẳng UID (8 - 25 chữ số)
        if (/^\d{8,25}$/.test(rawTarget)) {
          targetID = rawTarget;
          const userRows = await execute(
            'SELECT name FROM messenger_users WHERE thread_id = ? AND psid = ? LIMIT 1',
            [sThreadID, targetID]
          );
          if (userRows && userRows.length > 0 && userRows[0].name) {
            targetName = userRows[0].name;
          }
        }

        // 2.2 Ưu tiên lấy từ mentions trong tin nhắn nếu có tag thật
        if (!targetID && event && event.mentions && typeof event.mentions === 'object') {
          const mentionEntries = Object.entries(event.mentions).filter(([uid]) => String(uid) !== sBotID && String(uid) !== sSenderID);
          if (mentionEntries.length === 1) {
            targetID = String(mentionEntries[0][0]);
            targetName = String(mentionEntries[0][1] || '').replace(/^@+/, '').trim() || targetName;
          } else if (mentionEntries.length > 1) {
            const cleanQuery = rawTarget.replace(/^@+/, '').toLowerCase();
            const matched = mentionEntries.find(([uid, name]) =>
              String(name).toLowerCase().includes(cleanQuery) || cleanQuery.includes(String(name).toLowerCase())
            );
            if (matched) {
              targetID = String(matched[0]);
              targetName = String(matched[1]).replace(/^@+/, '').trim();
            }
          }
        }

        // 2.3 Tìm kiếm theo tên trong SQLite messenger_users
        if (!targetID) {
          const cleanName = rawTarget.replace(/^@+/, '').trim();
          const allThreadUsers = await execute(
            'SELECT psid, name FROM messenger_users WHERE thread_id = ? AND name IS NOT NULL AND name != ""',
            [sThreadID]
          );
          let searchRows = matchUsersByName(allThreadUsers, cleanName);

          if (!searchRows || searchRows.length === 0) {
            throw new Error(`Không tìm thấy thành viên nào có tên "${cleanName}" trong nhóm chat.`);
          }

          if (searchRows.length > 1) {
            const targetLower = cleanName.toLowerCase().normalize('NFC');
            const exactMatches = searchRows.filter(r => String(r.name || '').toLowerCase().normalize('NFC') === targetLower);
            if (exactMatches.length === 1) {
              targetID = exactMatches[0].psid;
              targetName = exactMatches[0].name;
            } else {
              const candidateList = searchRows.slice(0, 5).map(r => `• ${r.name} (UID: ${r.psid})`).join('\n');
              throw new Error(`Có ${searchRows.length} thành viên trùng tên "${cleanName}". Để tránh kick nhầm, vui lòng tag (@) trực tiếp hoặc nhập UID:\n${candidateList}`);
            }
          } else {
            targetID = searchRows[0].psid;
            targetName = searchRows[0].name;
          }
        }

        if (!targetID) {
          throw new Error(`Không thể xác định UID của thành viên "${rawTarget}".`);
        }

        // 3. Các lớp bảo vệ an toàn (Safety Guardrails)
        if (targetID === sBotID) {
          throw new Error('Bot không thể tự kick chính mình ra khỏi nhóm.');
        }
        if (targetID === sSenderID) {
          throw new Error('Bạn không thể tự kick chính mình qua bot.');
        }
        if (isAdminBot(targetID, api)) {
          throw new Error('Không thể kick Admin Bot.');
        }
        if (adminIds.includes(targetID)) {
          throw new Error(`Không thể kick ${targetName} vì người này là Quản trị viên của nhóm.`);
        }

        const kickFn = api?.removeUserFromGroup || api?.removeParticipant || api?.removeUser;
        if (typeof kickFn !== 'function') {
          throw new Error('Hệ thống hiện tại không tìm thấy API xóa thành viên khỏi nhóm trên thư viện FCA.');
        }

        // 4. Gửi yêu cầu xác nhận 2 bước qua ConfirmationManager (SEC-05)
        const reasonLine = args.reason ? `\n📌 Lý do: ${args.reason}` : '';
        const promptText =
          `⚠️ **XÁC NHẬN KICK THÀNH VIÊN**\n` +
          `👤 Thành viên: ${targetName} (UID: ${targetID})${reasonLine}\n` +
          `━━━━━━━━━━━━━\n` +
          `👉 Hãy **Reply tin nhắn này** với nội dung: "Đồng ý" hoặc "Xác nhận" trong vòng 60 giây để thực hiện (hoặc "Hủy" để hủy bỏ).`;

        const confReq = await confirmationManager.requestConfirmation({
          threadID: sThreadID,
          userID: sSenderID,
          actionType: 'kick_member',
          payload: {
            targetID,
            targetName,
            reason: args.reason || '',
            botID: sBotID
          },
          promptMessage: promptText,
          api,
          replyToMessageID: event?.messageID,
          ttlSeconds: 60
        });

        return {
          requiresConfirmation: true,
          status: 'PENDING_CONFIRMATION',
          confirmId: confReq.confirmId,
          targetID,
          targetName,
          message: `Đã gửi yêu cầu xác nhận kick thành viên ${targetName} (UID: ${targetID}).`
        };
      }
    });
  }
}

module.exports = new ToolRegistry();
