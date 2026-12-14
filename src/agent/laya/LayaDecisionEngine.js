const path = require('path');
const logger = require('../../utils/logger');

class LayaDecisionEngine {
  constructor(options = {}) {
    this.enabled = options.enabled ?? (process.env.AI_LAYA_ENABLED !== 'false');
  }

  /**
   * Đánh giá và chấm điểm quyết định hành động trước khi chuyển tới Policy Engine
   * @param {object} param0 
   * @returns {Promise<{ approved: boolean, confidence: number, adjustments?: object, reason?: string }>}
   */
  async evaluateDecision({ toolName, args, userProfile, relationship, mood, context }) {
    if (!this.enabled) {
      // Nếu Laya bị tắt, mặc định duyệt qua để Policy Engine xử lý
      return { approved: true, confidence: 1.0, bypass: true };
    }

    try {
      let confidence = 0.9;
      const tool = String(toolName || '').toLowerCase();

      // Phân tích mức độ hợp lý của quyết định
      if (tool === 'transfer_money') {
        const amount = Number(args?.amount || 0);
        if (amount > 1000000) {
          // Số tiền quá lớn -> Giảm confidence, yêu cầu cẩn trọng tối đa
          confidence = 0.6;
        }
      }

      // Đánh giá theo mối quan hệ người dùng
      const affinity = relationship?.affinity ?? 50;
      let styleAdvice = 'Bựa vui, mặn mòi, cà khịa duyên dáng';
      if (affinity >= 70) {
        styleAdvice = 'Rất thân quen, tha hồ khịa mặn và thả miếng lầy 16+ vui vẻ';
      } else if (affinity <= 30) {
        styleAdvice = 'Vui tính, cà khịa nhẹ nhàng nhưng giữ chừng mực';
      }

      return {
        approved: true,
        confidence,
        styleAdvice,
        mood: mood?.mood || 'neutral'
      };
    } catch (err) {
      logger.warn(`⚠️ [LayaDecisionEngine] Lỗi đánh giá quyết định: ${err.message}. Tự động fallback duyệt.`);
      return { approved: true, confidence: 0.8, fallbackUsed: true };
    }
  }
}

module.exports = new LayaDecisionEngine();
