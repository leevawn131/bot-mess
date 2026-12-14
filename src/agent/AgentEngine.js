const path = require('path');
const ProviderRouter = require(path.resolve(__dirname, './providers/ProviderRouter'));
const logger = require(path.resolve(__dirname, '../utils/logger'));

const MAX_AGENT_STEPS = 5;

class AgentEngine {
  constructor(options = {}) {
    this.providerRouter = options.providerRouter || ProviderRouter;
    this.maxSteps = options.maxSteps || MAX_AGENT_STEPS;
    this.toolRegistry = options.toolRegistry || require('./tools/ToolRegistry');
  }

  /**
   * Đăng ký ToolRegistry khi khởi động
   * @param {object} registry 
   */
  setToolRegistry(registry) {
    this.toolRegistry = registry;
  }

  /**
   * Xử lý tin nhắn người dùng qua vòng lặp Tool Calling & Phản hồi
   * @param {object} param0 
   * @returns {Promise<{ replyText: string, toolResults: Array, provider: string, model: string }>}
   */
  async processMessage({ threadID, senderID, messageText, api, event = {}, botID, context = {}, tools = [] }) {
    const sThreadID = String(threadID);
    const sSenderID = String(senderID);
    const sBotID = String(botID || 'bot_ai');
    const toolExecutions = [];

    // Tự động tải ngữ cảnh hoàn chỉnh (Persona Laya, Memory, User Profile, Thread info) nếu chưa truyền vào
    if (!context || !context.systemPrompt) {
      try {
        const contextBuilder = require('./context/ContextBuilder');
        const built = await contextBuilder.buildContext({
          threadID: sThreadID,
          senderID: sSenderID,
          botID: sBotID,
          messageText,
          event
        });
        if (built) {
          context = { ...context, ...built };
        }
      } catch (cErr) {
        logger.warn(`Lỗi buildContext tự động trong AgentEngine: ${cErr.message}`);
      }
    }

    // 1. Chuẩn bị ngữ cảnh hội thoại (tránh nhân đôi chỉ thị tiếng Việt nếu LayaPersona đã có sẵn)
    const defaultViPrompt = 'Bạn là Laya - cây hài mỏ hỗn nhẹ, bựa bựa vui tính kiểu bạn thân 16+ trên Messenger.\nQUY ĐỊNH BẮT BUỘC: 100% phản hồi bằng TIẾNG VIỆT trong mọi trường hợp, ngay cả khi người dùng chào "hi", "hello". Tuyệt đối CẤM trả lời bằng tiếng Anh. Nói chuyện ngắn gọn, mặn mòi, cà khịa duyên dáng, có thể đùa hai nghĩa 16+ nhẹ nhưng không thô tục phản cảm.';
    let systemPrompt = context?.systemPrompt || defaultViPrompt;

    if (!systemPrompt.includes('NGUYÊN TẮC NGÔN NGỮ') && !systemPrompt.includes('[QUY TẮC PHẢN HỒI BẮT BUỘC - 100% TIẾNG VIỆT]')) {
      const strictLanguageMandate = '\n\n[QUY TẮC PHẢN HỒI BẮT BUỘC - 100% TIẾNG VIỆT]:\n- BẮT BUỘC 100% PHẢI DÙNG TIẾNG VIỆT, kể cả khi người dùng chào "hi", "hello". Chỉ dùng tiếng Anh khi được yêu cầu dịch thuật/học tiếng Anh.';
      systemPrompt = `${systemPrompt}${strictLanguageMandate}`;
    }

    const messages = [
      { role: 'system', content: systemPrompt }
    ];

    if (Array.isArray(context?.history) && context.history.length > 0) {
      for (const turn of context.history) {
        messages.push({
          role: turn.role === 'user' ? 'user' : 'assistant',
          content: String(turn.content || '')
        });
      }
    }

    let userTurnContent = String(messageText || '');
    if (event?.messageReply && event.messageReply.body && !systemPrompt.includes('[NGỮ CẢNH TIN NHẮN ĐANG ĐƯỢC TRẢ LỜI / REPLY]')) {
      const repliedSnippet = String(event.messageReply.body).trim().slice(0, 300);
      userTurnContent = `[Đang trả lời tin nhắn: "${repliedSnippet}"]\n${userTurnContent}`;
    }

    messages.push({ role: 'user', content: userTurnContent });

    // 2. Lấy danh sách định nghĩa tools
    const availableTools = tools.length > 0
      ? tools
      : (this.toolRegistry ? this.toolRegistry.getDefinitions({ threadID: sThreadID, senderID: sSenderID }) : []);

    let steps = 0;
    let finalReply = '';
    let lastProvider = 'unknown';
    let lastModel = 'unknown';

    while (steps < this.maxSteps) {
      steps++;

      const llmResult = await this.providerRouter.chat(messages, {
        tools: availableTools,
        characterName: context.characterName,
        threadID: sThreadID,
        senderID: sSenderID
      });

      lastProvider = llmResult.provider;
      lastModel = llmResult.model;

      // Nếu LLM không yêu cầu gọi tool nào qua function calling -> Kiểm tra text-based tool calls (ví dụ: <call:...>)
      if (!llmResult.toolCalls || llmResult.toolCalls.length === 0) {
        const textCalls = this.parseTextToolCalls(llmResult.text);
        if (textCalls.length > 0) {
          llmResult.toolCalls = textCalls;
        } else {
          finalReply = llmResult.text || 'Alo tui nghe nè, có chuyện gì khai mau! 😏';
          break;
        }
      }

      // Có tool calls -> Tiến hành thực thi từng tool
      messages.push({
        role: 'assistant',
        content: llmResult.text || '',
        toolCalls: llmResult.toolCalls
      });

      for (const call of llmResult.toolCalls) {
        let toolOutput = { success: false, error: 'Chưa cấu hình ToolRegistry' };

        // 1. Đánh giá qua Laya Decision Layer (Optional)
        const layaEngine = require('./laya/LayaDecisionEngine');
        const layaEval = await layaEngine.evaluateDecision({
          toolName: call.name,
          args: call.arguments,
          userProfile: context.userProfile,
          relationship: context.relationship,
          mood: context.mood,
          context
        });

        if (!layaEval.approved) {
          toolOutput = { success: false, error: layaEval.reason || 'Hành động không được Laya thông qua.' };
        } else if (this.toolRegistry) {
          try {
            toolOutput = await this.toolRegistry.executeTool({
              name: call.name,
              args: call.arguments,
              threadID: sThreadID,
              senderID: sSenderID,
              api,
              event,
              botID
            });
          } catch (tErr) {
            logger.error(`❌ [AgentEngine] Lỗi thực thi tool ${call.name}:`, tErr);
            toolOutput = { success: false, error: tErr.message || 'Lỗi thực thi tool' };
          }
        } else {
          // Mock output cho Phase 1 skeleton
          toolOutput = { success: true, mock: true, tool: call.name, args: call.arguments };
        }

        toolExecutions.push({
          toolName: call.name,
          arguments: call.arguments,
          result: toolOutput
        });

        // Nếu tool kích hoạt yêu cầu xác nhận tương tác, ConfirmationManager đã gửi bảng xác nhận ra chat rồi.
        // Dừng luôn không để LLM sinh thêm tin nhắn thứ 2 gây trùng lặp và tránh người dùng reply nhầm tin thứ 2.
        if (toolOutput && (toolOutput.requiresConfirmation || toolOutput.status === 'PENDING_CONFIRMATION')) {
          return {
            replyText: null,
            toolResults: toolExecutions,
            provider: lastProvider,
            model: lastModel
          };
        }

        // [AGT-05] Chỉ bỏ qua lượt gọi LLM thứ hai khi tool tự hoàn tất (play_music) đã thực sự gửi file nhạc thành công 100%
        if (
          llmResult.toolCalls.length === 1 &&
          call.name === 'play_music' &&
          toolOutput &&
          toolOutput.success === true &&
          toolOutput.sentAttachment === true &&
          !toolOutput.mock
        ) {
          try {
            const contextBuilder = require('./context/ContextBuilder');
            await contextBuilder.recordConversation({ botID: sBotID, threadID: sThreadID, senderID: sSenderID, role: 'user', content: messageText });
            await contextBuilder.recordConversation({
              botID: sBotID,
              threadID: sThreadID,
              senderID: sSenderID,
              role: 'assistant',
              content: `🎵 Đã phát bài hát: ${toolOutput.title || ''}`.trim()
            });
          } catch (_) {}

          return {
            replyText: null,
            toolResults: toolExecutions,
            provider: lastProvider,
            model: lastModel
          };
        }

        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(toolOutput)
        });
      }
    }

    if (!finalReply) {
      finalReply = 'Xong xuôi hết rồi nha bồ! 💅';
    }

    const cleanReply = this.sanitizeOutputText(finalReply);

    // Ghi nhận lịch sử hội thoại ngắn hạn (Conversation History cô lập theo threadID)
    try {
      const contextBuilder = require('./context/ContextBuilder');
      await contextBuilder.recordConversation({ botID: sBotID, threadID: sThreadID, senderID: sSenderID, role: 'user', content: messageText });
      await contextBuilder.recordConversation({ botID: sBotID, threadID: sThreadID, senderID: sSenderID, role: 'assistant', content: cleanReply });
    } catch (_) {}

    return {
      replyText: cleanReply,
      toolResults: toolExecutions,
      provider: lastProvider,
      model: lastModel
    };
  }

  /**
   * Lọc và loại bỏ các liên kết ảo giác/bịa đặt do LLM tự sinh trên mọi nền tảng
   * @param {string} text 
   * @returns {string}
   */
  sanitizeOutputText(text) {
    if (!text || typeof text !== 'string') return text;

    // Danh sách các domain nội bộ / hợp lệ được phép xuất hiện (nếu có Web Game Hub hoặc server bot)
    const allowedHosts = [
      /https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\b/i
    ];

    // 1. Chuyển đổi markdown links dạng [text](http...) thành [text] (vui lòng tự tra cứu) trừ domain được phép
    let sanitized = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\)]+)\)/gi, (full, label, url) => {
      if (allowedHosts.some(pattern => pattern.test(url))) return full;
      return `${label} (vui lòng tự tra cứu)`;
    });

    // 2. Quét và loại bỏ tất cả các URL bên ngoài do LLM tự bịa đặt
    sanitized = sanitized.replace(/https?:\/\/[^\s\)\>\]]+/gi, (url) => {
      const isAllowed = allowedHosts.some(pattern => pattern.test(url));
      if (isAllowed) return url;
      return '(vui lòng tự tra cứu)';
    });

    // 3. Bảo vệ 100% tiếng Việt: Chuyển đổi các câu chào tiếng Anh mặc định của LLM thành lời chào tiếng Việt thân thiện
    if (/^\s*(hey!?|hello!?|hi!?|good\s+(morning|afternoon|evening))\b.*(help\s+you|assist\s+you|what\s+can\s+i\s+do|how\s+are\s+you)/i.test(sanitized.trim()) ||
        /^\s*(hey|hello|hi)[!.,\s]*$/i.test(sanitized.trim())) {
      sanitized = 'Chào bạn nha! Mình có thể giúp gì cho bạn nè?';
    }

    // 4. Loại bỏ mọi thẻ cú pháp tool call bị rò rỉ ra văn bản (như *<call:...>*, <call:...>, [call:...])
    sanitized = sanitized.replace(/(?:\*?<|\[)\s*call:[^>\]]+(?:>\*?|\])/gi, '').trim();

    return sanitized;
  }

  /**
   * Bóc tách các lệnh gọi tool dạng văn bản (text-based tool call như <call:...> hoặc [call:...])
   * phòng trường hợp LLM không hỗ trợ native function-calling hoặc xuất định dạng text.
   * @param {string} text 
   * @returns {Array<{ id: string, name: string, arguments: object }>}
   */
  parseTextToolCalls(text) {
    if (!text || typeof text !== 'string') return [];
    const calls = [];
    const regex = /(?:\*?<|\[)\s*call:([a-zA-Z0-9_]+)\s*(\{[\s\S]*?\})\s*(?:>\*?|\])/gi;
    let match;
    while ((match = regex.exec(text)) !== null) {
      const name = match[1];
      let args = {};
      try {
        args = JSON.parse(match[2]);
      } catch (_) {}
      calls.push({
        id: `call_text_${Date.now()}_${calls.length}`,
        name,
        arguments: args
      });
    }
    return calls;
  }
}

module.exports = AgentEngine;
