const path = require('path');
const { checkPermission, isAdminBot } = require(path.resolve(__dirname, '../../../modules/utils/checkPermission'));
const logger = require(path.resolve(__dirname, '../../utils/logger'));

// Phân cấp mức độ rủi ro (Risk Levels)
const RiskLevels = {
  LOW: 'LOW',
  MEDIUM: 'MEDIUM',
  HIGH: 'HIGH',
  CRITICAL: 'CRITICAL'
};

class PolicyEngine {
  /**
   * Kiểm tra xem người dùng có quyền gọi Tool hay không
   * @param {object} param0 
   * @returns {Promise<{ allowed: boolean, reason?: string, requiresConfirmation?: boolean }>}
   */
  async evaluateToolCall({ tool, threadID, senderID, api, args = {} }) {
    const sThreadID = String(threadID);
    const sSenderID = String(senderID);

    // 1. Kiểm tra xem tool có nằm trong danh mục cấm tuyệt đối hay không
    const bannedTools = ['shell', 'exec', 'eval', 'raw_sql', 'get_env', 'read_file', 'write_file'];
    if (bannedTools.includes(tool.name.toLowerCase())) {
      logger.error(`🚨 [Security] Phát hiện cố gắng gọi tool bị cấm tuyệt đối: ${tool.name} từ UID=${sSenderID}`);
      return { allowed: false, reason: 'Hành động này bị cấm tuyệt đối vì lý do bảo mật hệ thống.' };
    }

    // 2. Kiểm tra phân quyền thực tế qua checkPermission của bot-mess
    try {
      if (typeof checkPermission === 'function') {
        const permResult = await checkPermission(sThreadID, sSenderID, api, tool.name);
        if (!permResult.allowed) {
          logger.warn(`⛔ [Policy] Từ chối thực thi tool "${tool.name}" cho UID=${sSenderID} do thiếu quyền: ${permResult.reason}`);
          return { allowed: false, reason: permResult.reason || 'Bạn không có quyền thực hiện lệnh này trong nhóm.' };
        }
      }
    } catch (permErr) {
      logger.error(`Lỗi khi checkPermission cho tool ${tool.name}:`, permErr);
      return { allowed: false, reason: 'Lỗi kiểm tra quyền hạn hệ thống.' };
    }

    // 3. Kiểm tra yêu cầu xác nhận tương tác đối với thao tác rủi ro cao (HIGH / CRITICAL)
    const requiresConfirmation = Boolean(
      tool.requiresConfirmation ||
      tool.riskLevel === RiskLevels.HIGH ||
      tool.riskLevel === RiskLevels.CRITICAL
    );

    return {
      allowed: true,
      requiresConfirmation,
      riskLevel: tool.riskLevel || RiskLevels.LOW
    };
  }

  /**
   * Kiểm tra tính hợp lệ của tham số theo Schema
   */
  validateArgs(schema, args) {
    if (!schema || !schema.properties) return { valid: true };

    // Tự động chuẩn hóa các alias phổ biến của tham số do các LLM khác nhau sinh ra
    if (args && typeof args === 'object') {
      if (!args.recipient && (args.receiver_uid || args.receiver_name || args.to || args.user || args.receiver)) {
        args.recipient = args.receiver_uid || args.receiver_name || args.to || args.user || args.receiver;
      }
      if (!args.query && (args.songName || args.song || args.title || args.name)) {
        args.query = args.songName || args.song || args.title || args.name;
      }
      if (!args.fact && (args.content || args.info || args.memory)) {
        args.fact = args.content || args.info || args.memory;
      }
      if (!args.target && (args.user || args.targetID || args.uid || args.username || args.name || args.member)) {
        args.target = args.user || args.targetID || args.uid || args.username || args.name || args.member;
      }
    }

    const required = schema.required || [];
    for (const reqKey of required) {
      if (args[reqKey] === undefined || args[reqKey] === null || args[reqKey] === '') {
        return { valid: false, error: `Thiếu tham số bắt buộc: "${reqKey}"` };
      }
    }

    for (const [key, prop] of Object.entries(schema.properties)) {
      if (args[key] !== undefined && args[key] !== null) {
        const val = args[key];
        if (prop.type === 'number' || prop.type === 'integer') {
          if (typeof val === 'number') {
            if (Number.isNaN(val)) {
              return { valid: false, error: `Tham số "${key}" phải là số.` };
            }
          } else if (typeof val === 'string') {
            // Hỗ trợ chuỗi số hoặc định dạng tiền tệ như "50000", "50.000", "1,5tr", "50k", "50m", "100 nghìn"
            const str = val.trim().toLowerCase();
            const match = str.match(/^([\d.,]+)\s*([kmb]|tr|triệu|trieu|nghìn|nghin|ngàn|ngan|tỷ|ty)?$/i);
            let numStr = match ? match[1] : str;
            if (/^\d{1,3}(\.\d{3})+$/.test(numStr)) {
              numStr = numStr.replace(/\./g, '');
            } else if (/^\d{1,3}(,\d{3})+$/.test(numStr)) {
              numStr = numStr.replace(/,/g, '');
            } else if (/^\d+,\d+$/.test(numStr)) {
              numStr = numStr.replace(',', '.');
            } else {
              numStr = numStr.replace(/,/g, '');
            }
            const parsed = parseFloat(numStr);
            if (Number.isNaN(parsed)) {
              return { valid: false, error: `Tham số "${key}" phải là số.` };
            }
          } else {
            return { valid: false, error: `Tham số "${key}" phải là số.` };
          }
        } else if (prop.type === 'string') {
          if (typeof val !== 'string') {
            return { valid: false, error: `Tham số "${key}" phải là chuỗi văn bản.` };
          }
        } else if (prop.type === 'boolean') {
          if (typeof val !== 'boolean') {
            return { valid: false, error: `Tham số "${key}" phải là true hoặc false.` };
          }
        }
      }
    }

    return { valid: true };
  }
}

module.exports = {
  PolicyEngine: new PolicyEngine(),
  RiskLevels
};
