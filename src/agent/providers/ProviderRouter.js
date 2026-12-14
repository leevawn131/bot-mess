const path = require('path');
const MockProvider = require('./MockProvider');
const GroqProvider = require(path.resolve(__dirname, '../../providers/GroqProvider'));
const GeminiProvider = require(path.resolve(__dirname, '../../providers/GeminiProvider'));
const OpenAIProvider = require(path.resolve(__dirname, '../../providers/OpenAIProvider'));
const OllamaProvider = require(path.resolve(__dirname, '../../providers/OllamaProvider'));
const logger = require(path.resolve(__dirname, '../../utils/logger'));

class ProviderRouter {
  constructor() {
    this.providers = {
      mock: new MockProvider(),
      groq: new GroqProvider(),
      gemini: new GeminiProvider(),
      openai: new OpenAIProvider(),
      ollama: new OllamaProvider()
    };

    // Circuit Breaker: Tạm thời vô hiệu hóa provider bị lỗi mạng/timeout trong 60 giây
    this.circuitBreakers = new Map();
  }

  /**
   * [SEC-08] Chỉ cho phép sử dụng MockProvider trong môi trường kiểm thử tự động
   */
  isMockAllowed() {
    return process.env.NODE_ENV === 'test' || process.env.ALLOW_MOCK_PROVIDER === 'true';
  }

  /**
   * Đánh dấu provider gặp lỗi để tránh lặp lại timeout
   * @param {string} name 
   * @param {string} reason 
   * @param {number} cooldownMs 
   */
  tripCircuit(name, reason, cooldownMs = 60000) {
    this.circuitBreakers.set(name, {
      trippedAt: Date.now(),
      cooldownMs,
      reason
    });
    logger.warn(`🔌 [CircuitBreaker] Tạm dừng sử dụng provider "${name}" trong ${cooldownMs / 1000}s do lỗi: ${reason}`);
  }

  /**
   * Kiểm tra xem provider có đang trong trạng thái ngắt mạch (Circuit Tripped) không
   * @param {string} name 
   * @returns {boolean}
   */
  isCircuitOpen(name) {
    const record = this.circuitBreakers.get(name);
    if (!record) return false;
    if (Date.now() - record.trippedAt > record.cooldownMs) {
      this.circuitBreakers.delete(name);
      return false; // Đã hết thời gian cooldown, cho phép thử lại
    }
    return true; // Đang bị ngắt
  }

  /**
   * Reset Circuit Breaker (cho kiểm thử hoặc khi admin reload)
   */
  resetCircuits() {
    this.circuitBreakers.clear();
  }

  /**
   * Kiểm tra xem provider có sẵn API key / endpoint hợp lệ hay không
   * @param {string} name 
   * @returns {boolean}
   */
  isProviderAvailable(name) {
    const key = String(name || '').toLowerCase().trim();
    if (key === 'mock') return this.isMockAllowed();
    if (this.isCircuitOpen(key)) return false;

    if (key === 'groq') return Boolean(process.env.GROQ_APIKEY && process.env.GROQ_APIKEY.trim() && !process.env.GROQ_APIKEY.includes('your_groq_api_key'));
    if (key === 'gemini') {
      const gemKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
      return Boolean(gemKey.trim() && !gemKey.includes('your_gemini_api_key'));
    }
    if (key === 'openai') return Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim() && !process.env.OPENAI_API_KEY.includes('your_openai_api_key'));
    if (key === 'ollama') return Boolean(process.env.AI_OLLAMA_HOST || process.env.OLLAMA_HOST);
    return false;
  }

  /**
   * Lấy danh sách chuỗi fallback các provider có thể sử dụng
   * @returns {string[]}
   */
  getProviderChain() {
    const allowMock = this.isMockAllowed();
    const primary = (process.env.AI_PRIMARY_PROVIDER || process.env.AI_PROVIDER || 'groq').toLowerCase().trim();
    const defaultFallbacks = allowMock ? 'gemini,openai,ollama,mock' : 'gemini,openai,ollama';
    const fallbackConfig = (process.env.AI_FALLBACK_PROVIDERS || defaultFallbacks)
      .split(',')
      .map(s => s.toLowerCase().trim())
      .filter(Boolean);

    const candidates = [primary, ...fallbackConfig];
    const chain = [];

    for (const name of candidates) {
      if (name === 'mock' && !allowMock) continue;
      if (!chain.includes(name) && this.providers[name]) {
        if (this.isProviderAvailable(name)) {
          chain.push(name);
        }
      }
    }

    if (allowMock && !chain.includes('mock')) {
      chain.push('mock');
    }

    return chain;
  }

  /**
   * Gửi prompt tới LLM qua chuỗi Fallback an toàn với Circuit Breaker
   * @param {string|Array} prompt 
   * @param {object} options 
   * @returns {Promise<{ text: string, toolCalls: Array, provider: string, model: string, latencyMs: number }>}
   */
  async chat(prompt, options = {}) {
    if (options.forceProvider && this.providers[options.forceProvider]) {
      return await this.providers[options.forceProvider].chat(prompt, options);
    }

    const chain = this.getProviderChain();
    let lastError = null;

    for (const providerName of chain) {
      const provider = this.providers[providerName];
      if (!provider) continue;

      let raceTimer = null;
      try {
        const timeoutMs = options.timeoutMs || 10000;
        const result = await Promise.race([
          provider.chat(prompt, { ...options, timeout: timeoutMs }),
          new Promise((_, reject) => {
            raceTimer = setTimeout(() => {
              const err = new Error(`Provider ${providerName} timed out (${timeoutMs}ms)`);
              err.code = 'ETIMEDOUT';
              reject(err);
            }, timeoutMs);
          })
        ]);

        return {
          text: result.text || '',
          toolCalls: Array.isArray(result.toolCalls) ? result.toolCalls : [],
          provider: result.provider || providerName,
          model: result.model || 'unknown',
          latencyMs: result.latencyMs || 0
        };
      } catch (err) {
        lastError = err;
        const status = err.status || err.response?.status;
        // Chỉ ngắt mạch 60s đối với lỗi mạng/timeout/rate-limit/server/auth, không ngắt toàn bộ provider vì 1 request lỗi 400
        if (providerName !== 'mock' && status !== 400) {
          this.tripCircuit(providerName, err.message, 60000);
        }
        logger.warn(`⚠️ [ProviderRouter] Provider "${providerName}" thất bại: ${err.message}. Đang thử provider tiếp theo trong chuỗi...`);
      } finally {
        if (raceTimer) clearTimeout(raceTimer);
      }
    }

    // [SEC-08] Tuyệt đối không trả dữ liệu giả từ MockProvider trên môi trường Production
    if (this.isMockAllowed()) {
      logger.warn('🧪 [ProviderRouter] Toàn bộ providers thực tế không khả dụng trong môi trường test, chuyển sang MockProvider.');
      return await this.providers.mock.chat(prompt, options);
    }

    logger.error('❌ [ProviderRouter] Toàn bộ nhà cung cấp AI thực tế đều thất bại hoặc chưa cấu hình API key.');
    throw lastError || new Error('Tất cả nhà cung cấp AI thực tế hiện không khả dụng.');
  }
}

module.exports = new ProviderRouter();
