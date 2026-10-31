const path = require('path');
const BaseProvider = require(path.resolve(__dirname, '../../providers/BaseProvider'));

class MockProvider extends BaseProvider {
  constructor() {
    super('Mock');
    this.model = 'mock-agent-v1';
  }

  async health() {
    return { ok: true, provider: this.name, model: this.model };
  }

  /**
   * Trích xuất nội dung tin nhắn người dùng gần nhất từ prompt
   * @param {string|Array} prompt 
   * @returns {string}
   */
  _extractLastUserMessage(prompt) {
    if (typeof prompt === 'string') return prompt;
    if (Array.isArray(prompt)) {
      for (let i = prompt.length - 1; i >= 0; i--) {
        if (prompt[i].role === 'user') {
          return String(prompt[i].content || '');
        }
      }
    }
    return '';
  }

  /**
   * Kiểm tra xem lượt hội thoại trước đó có kết quả tool hay không
   * @param {string|Array} prompt 
   * @returns {object|null}
   */
  _extractLastToolResult(prompt) {
    if (!Array.isArray(prompt)) return null;
    for (let i = prompt.length - 1; i >= 0; i--) {
      if (prompt[i].role === 'tool') {
        try {
          return typeof prompt[i].content === 'string'
            ? JSON.parse(prompt[i].content)
            : prompt[i].content;
        } catch (_) {
          return { raw: prompt[i].content };
        }
      }
    }
    return null;
  }

  async chat(prompt, options = {}) {
    const startTime = Date.now();

    // 1. Giả lập lỗi / timeout phục vụ kiểm thử
    if (options.simulateError) {
      throw new Error(options.simulateErrorMessage || 'Simulated MockProvider failure');
    }
    if (options.simulateTimeout) {
      const delayMs = options.simulateDelayMs || 500;
      await new Promise(r => setTimeout(r, delayMs));
      const err = new Error('Simulated MockProvider timeout');
      err.code = 'ETIMEDOUT';
      throw err;
    }
    if (options.simulate429) {
      const err = new Error('Simulated MockProvider 429 Rate Limit');
      err.status = 429;
      err.response = { status: 429, data: 'Rate limit exceeded' };
      throw err;
    }

    const lastToolResult = this._extractLastToolResult(prompt);
    const userMessage = this._extractLastUserMessage(prompt).trim();
    const normalized = userMessage.toLowerCase();

    // 2. Nếu vừa nhận kết quả thực thi Tool -> Phản hồi ngôn ngữ tự nhiên
    if (lastToolResult) {
      let followUpText = 'Đã xử lý xong yêu cầu của bạn!';
      if (lastToolResult.tool === 'play_music') {
        followUpText = lastToolResult.success
          ? `🎵 Đã bật bài "${lastToolResult.title || 'bài hát'}" cho bạn rồi nhé!`
          : `❌ Không thể phát nhạc: ${lastToolResult.error || 'Lỗi không xác định'}`;
      } else if (lastToolResult.tool === 'transfer_money') {
        followUpText = lastToolResult.success
          ? `✅ Giao dịch chuyển tiền thành công!`
          : `❌ Giao dịch chuyển tiền thất bại: ${lastToolResult.error || 'Lỗi'}`;
      } else if (lastToolResult.tool === 'check_balance') {
        followUpText = `💰 Số dư hiện tại của bạn: ${(lastToolResult.credits || 0).toLocaleString('vi-VN')} xu.`;
      } else if (lastToolResult.tool === 'get_group_info') {
        followUpText = `👥 Nhóm: ${lastToolResult.threadName || 'Không tên'} | Thành viên: ${lastToolResult.participantCount || 0}`;
      }

      return {
        text: followUpText,
        toolCalls: [],
        provider: this.name,
        model: this.model,
        latencyMs: Date.now() - startTime
      };
    }

    // 3. Phân tích intent và sinh Tool Calls tương ứng
    const hasTools = Array.isArray(options.tools) && options.tools.length > 0;
    const toolCalls = [];
    let responseText = '';

    // Intent: Phát nhạc ("bật", "phát", "play", "nghe bài")
    const musicMatch = /(?:bật|phát|play|mở|nghe)(?:\s+(?:bài|nhạc|ca\s*khúc))?\s+(.+)/i.exec(userMessage);
    if (hasTools && musicMatch) {
      let query = musicMatch[1].replace(/(?:đi|nhé|nha|giúp|cho tôi|cho tao|hộ tao|hộ)$/i, '').trim();
      if (!query) query = 'See You Again';
      toolCalls.push({
        id: `call_music_${Date.now()}`,
        name: 'play_music',
        arguments: { query }
      });
      responseText = `Đang tìm và chuẩn bị phát bài "${query}"...`;
    }
    // Intent: Chuyển tiền ("chuyển ... cho ...")
    else if (hasTools && /(?:chuyển|transfer|gửi|bắn)\s+(\d+[\w.]*)\s+(?:cho|qua|tới)\s+(.+)/i.test(userMessage)) {
      const match = /(?:chuyển|transfer|gửi|bắn)\s+(\d+[\w.]*)\s+(?:cho|qua|tới)\s+(.+)/i.exec(userMessage);
      const rawAmount = match ? match[1].toLowerCase() : '50k';
      let recipient = match ? match[2].trim() : 'Nam';

      // Parse money amount
      let amount = 50000;
      if (rawAmount.endsWith('k')) amount = parseFloat(rawAmount) * 1000;
      else if (rawAmount.endsWith('tr') || rawAmount.endsWith('m')) amount = parseFloat(rawAmount) * 1000000;
      else amount = parseInt(rawAmount, 10) || 50000;

      // Parse recipient & check mentions
      recipient = recipient.replace(/^@+/, '').trim();
      if (options.event?.mentions && typeof options.event.mentions === 'object') {
        const sBotID = String(options.botID || '');
        const entries = Object.entries(options.event.mentions).filter(([uid]) => String(uid) !== sBotID);
        if (entries.length === 1) {
          recipient = entries[0][0]; // Truyền trực tiếp UID
        }
      }

      toolCalls.push({
        id: `call_transfer_${Date.now()}`,
        name: 'transfer_money',
        arguments: { recipient, amount }
      });
      responseText = `Đang khởi tạo yêu cầu chuyển ${amount.toLocaleString('vi-VN')} xu cho ${recipient}...`;
    }
    // Intent: Kiểm tra số dư ("số dư", "tiền còn", "check balance")
    else if (hasTools && /(?:số\s*dư|kiểm\s*tra\s*(?:ví|tiền)|balance|tiền\s*còn)/i.test(normalized)) {
      toolCalls.push({
        id: `call_bal_${Date.now()}`,
        name: 'check_balance',
        arguments: {}
      });
      responseText = 'Đang kiểm tra số dư ví của bạn...';
    }
    // Intent: Thông tin nhóm ("thông tin nhóm", "group info")
    else if (hasTools && /(?:thông\s*tin\s*nhóm|group\s*info|box\s*info)/i.test(normalized)) {
      toolCalls.push({
        id: `call_group_${Date.now()}`,
        name: 'get_group_info',
        arguments: {}
      });
      responseText = 'Đang lấy thông tin nhóm chat...';
    }
    // Conversational Chat thông thường
    else {
      if (/(?:xin\s*chào|hello|hi\s*bot|chào\s*bạn)/i.test(normalized)) {
        responseText = 'Chào bạn nha! Mình là trợ lý AI. Mình có thể giúp gì cho bạn hôm nay nè? (nghe nhạc, tra cứu, chuyển tiền...)';
      } else {
        responseText = `Mình nghe bạn nói nè: "${userMessage}". Bạn có cần mình hỗ trợ bật nhạc hay gì không?`;
      }
    }

    return {
      text: responseText,
      toolCalls,
      provider: this.name,
      model: this.model,
      latencyMs: Date.now() - startTime
    };
  }
}

module.exports = MockProvider;
