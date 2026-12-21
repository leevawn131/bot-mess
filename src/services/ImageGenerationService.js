'use strict';

const path = require('path');
const axios = require('axios');

require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

let sharp = null;
try {
  sharp = require('sharp');
} catch (_) {
  sharp = null;
}

const DEFAULT_PROVIDER_ORDER = ['cloudflare', 'pollinations', 'nvidia', 'aihorde'];
const SUPPORTED_PROVIDERS = new Set(['cloudflare', 'pollinations', 'nvidia', 'aihorde', 'comfy']);
const AIHORDE_MODELS_CACHE_TTL_MS = 10 * 60 * 1000;
const MIN_VALID_IMAGE_BYTES = 128;
const MAX_CIRCUIT_BREAKER_ENTRIES = 32;

function clampInt(value, min, max, fallback) {
  const n = parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function alignToMultiple(value, multiple, min, max) {
  const clamped = clampInt(value, min, max, min);
  return Math.max(min, Math.min(max, Math.round(clamped / multiple) * multiple));
}

function isConfiguredSecret(val) {
  const s = String(val || '').trim();
  if (!s) return false;
  if (/^(your_|replace_with_|changeme|xxx|placeholder)/i.test(s)) return false;
  return true;
}

function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return { ext: 'png', mime: 'image/png' };
  }
  // WEBP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  // GIF: GIF87a / GIF89a
  if (buffer.subarray(0, 3).toString('ascii') === 'GIF') {
    return { ext: 'gif', mime: 'image/gif' };
  }
  return null;
}

function safeParseJsonBuffer(data) {
  try {
    if (Buffer.isBuffer(data)) {
      return JSON.parse(data.toString('utf8'));
    }
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      return JSON.parse(Buffer.from(data).toString('utf8'));
    }
    if (typeof data === 'string') {
      return JSON.parse(data);
    }
    if (data && typeof data === 'object') {
      return data;
    }
  } catch (_) {}
  return null;
}

function extractHttpErrorMessage(status, data, fallbackLabel) {
  const parsed = safeParseJsonBuffer(data);
  if (parsed) {
    if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
      const first = parsed.errors[0];
      return `HTTP ${status}: ${first.message || JSON.stringify(first)}`;
    }
    if (parsed.detail) return `HTTP ${status}: ${parsed.detail}`;
    if (parsed.message) return `HTTP ${status}: ${parsed.message}`;
    if (parsed.error?.message) return `HTTP ${status}: ${parsed.error.message}`;
    if (typeof parsed.error === 'string') return `HTTP ${status}: ${parsed.error}`;
  }
  return `${fallbackLabel} HTTP ${status}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class ImageGenerationService {
  constructor(options = {}) {
    this.httpClient = options.httpClient || axios;
    this.aiHordePollIntervalMs = options.aiHordePollIntervalMs || 3000;
    this.circuitBreakers = new Map();
    this.aiHordeModelsCache = { ts: 0, models: [] };
  }

  getProviderStatuses() {
    const order = this.getProviderOrder();
    return order.map((provider) => {
      let configured = true;
      let note = '';
      if (provider === 'cloudflare') {
        configured =
          isConfiguredSecret(process.env.CLOUDFLARE_ACCOUNT_ID) &&
          isConfiguredSecret(process.env.CLOUDFLARE_API_TOKEN);
        note = configured
          ? process.env.CLOUDFLARE_IMAGE_MODEL || '@cf/black-forest-labs/flux-1-schnell'
          : 'Thiếu CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN';
      } else if (provider === 'pollinations') {
        const hasKey = isConfiguredSecret(process.env.POLLINATIONS_API_KEY);
        note = `${process.env.POLLINATIONS_IMAGE_MODEL || 'flux'} (${hasKey ? 'có API key' : 'không key'})`;
      } else if (provider === 'nvidia') {
        configured = isConfiguredSecret(process.env.NVIDIA_API_KEY);
        note = configured
          ? process.env.NVIDIA_IMAGE_MODEL || 'black-forest-labs/flux.1-schnell'
          : 'Thiếu NVIDIA_API_KEY';
      } else if (provider === 'aihorde') {
        const rawKey = String(process.env.AIHORDE_API_KEY || '').trim();
        const isAnon = !isConfiguredSecret(rawKey) || rawKey === '0000000000';
        note = `${process.env.AIHORDE_MODEL || 'auto'} (${isAnon ? 'ẩn danh 0000000000' : 'có API key'})`;
      } else if (provider === 'comfy') {
        note = process.env.COMFYUI_HOST || '127.0.0.1:8188';
      }

      const breakerOpen = this.isCircuitOpen(provider);
      const breaker = breakerOpen ? this.circuitBreakers.get(provider) : null;
      return {
        provider,
        configured,
        breakerOpen,
        breakerReason: breaker?.reason || null,
        note,
      };
    });
  }

  getProviderOrder(overrideProvider = null) {
    if (overrideProvider) {
      const clean = String(overrideProvider).trim().toLowerCase();
      if (SUPPORTED_PROVIDERS.has(clean)) {
        return [clean];
      }
      throw new Error(
        `Provider không hợp lệ: "${overrideProvider}". Hỗ trợ: cloudflare, pollinations, nvidia, aihorde, comfy`
      );
    }

    const raw = String(process.env.IMAGE_PROVIDER_ORDER || '').trim();
    if (!raw) return [...DEFAULT_PROVIDER_ORDER];

    const list = raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => SUPPORTED_PROVIDERS.has(s));

    return list.length > 0 ? Array.from(new Set(list)) : [...DEFAULT_PROVIDER_ORDER];
  }

  getCircuitBreakerMs() {
    return clampInt(process.env.IMAGE_CIRCUIT_BREAKER_MS, 5000, 30 * 60 * 1000, 120000);
  }

  tripCircuit(provider, reason, customCooldownMs = null) {
    if (this.circuitBreakers.size >= MAX_CIRCUIT_BREAKER_ENTRIES) {
      const oldestKey = this.circuitBreakers.keys().next().value;
      if (oldestKey) this.circuitBreakers.delete(oldestKey);
    }
    const cooldownMs = customCooldownMs || this.getCircuitBreakerMs();
    this.circuitBreakers.set(provider, {
      trippedAt: Date.now(),
      cooldownMs,
      reason: String(reason || 'Unknown error').slice(0, 200),
    });
  }

  isCircuitOpen(provider) {
    const rec = this.circuitBreakers.get(provider);
    if (!rec) return false;
    if (Date.now() - rec.trippedAt >= rec.cooldownMs) {
      this.circuitBreakers.delete(provider);
      return false;
    }
    return true;
  }

  resetCircuit(provider) {
    if (provider) {
      this.circuitBreakers.delete(provider);
    } else {
      this.circuitBreakers.clear();
    }
  }

  async normalizeImageOutput(rawBuffer, providerName, modelName) {
    if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length < MIN_VALID_IMAGE_BYTES) {
      throw new Error(`${providerName} trả về dữ liệu ảnh rỗng hoặc quá nhỏ`);
    }

    const detected = detectImageType(rawBuffer);
    if (!detected) {
      const snippet = rawBuffer.subarray(0, 180).toString('utf8').replace(/\s+/g, ' ').trim();
      throw new Error(`${providerName} không trả về ảnh hợp lệ (${snippet || 'unknown bytes'})`);
    }

    // Messenger hiển thị ổn định nhất với JPG/PNG; convert WEBP sang JPG bằng sharp nếu khả dụng
    if (detected.ext === 'webp' && sharp) {
      try {
        const converted = await sharp(rawBuffer).jpeg({ quality: 92 }).toBuffer();
        return {
          buffer: converted,
          ext: 'jpg',
          mimeType: 'image/jpeg',
          provider: providerName,
          model: modelName,
        };
      } catch (_) {
        // Fallback giữ nguyên webp nếu sharp lỗi
      }
    }

    return {
      buffer: rawBuffer,
      ext: detected.ext,
      mimeType: detected.mime,
      provider: providerName,
      model: modelName,
    };
  }

  // ==========================================
  // 1. CLOUDFLARE WORKERS AI
  // ==========================================
  async generateWithCloudflare(prompt) {
    const accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
    const apiToken = String(process.env.CLOUDFLARE_API_TOKEN || '').trim();
    if (!isConfiguredSecret(accountId) || !isConfiguredSecret(apiToken)) {
      const err = new Error('Chưa cấu hình CLOUDFLARE_ACCOUNT_ID hoặc CLOUDFLARE_API_TOKEN');
      err.skipCircuitBreaker = true;
      throw err;
    }

    const model =
      String(process.env.CLOUDFLARE_IMAGE_MODEL || '').trim() ||
      '@cf/black-forest-labs/flux-1-schnell';
    const isFlux = /flux/i.test(model);
    const steps = isFlux
      ? clampInt(process.env.CLOUDFLARE_IMAGE_STEPS, 1, 8, 4)
      : clampInt(process.env.CLOUDFLARE_IMAGE_STEPS, 1, 20, 4);

    const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`;
    const body = isFlux
      ? { prompt, steps }
      : { prompt, num_steps: steps };

    const res = await this.httpClient.post(url, body, {
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      responseType: 'arraybuffer',
      timeout: 45000,
      validateStatus: () => true,
    });

    if (res.status >= 400) {
      const msg = extractHttpErrorMessage(res.status, res.data, 'Cloudflare Workers AI');
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }

    const contentType = String(res.headers?.['content-type'] || '').toLowerCase();
    let imgBuffer = null;

    if (contentType.includes('application/json')) {
      const json = safeParseJsonBuffer(res.data);
      if (!json || json.success === false) {
        throw new Error(extractHttpErrorMessage(res.status, res.data, 'Cloudflare Workers AI'));
      }
      const b64 = json.result?.image || json.image;
      if (!b64 || typeof b64 !== 'string') {
        throw new Error('Cloudflare Workers AI không trả về result.image');
      }
      imgBuffer = Buffer.from(b64, 'base64');
    } else {
      imgBuffer = Buffer.from(res.data);
    }

    return this.normalizeImageOutput(imgBuffer, 'cloudflare', model);
  }

  // ==========================================
  // 2. POLLINATIONS.AI
  // ==========================================
  async generateWithPollinations(prompt) {
    const apiKey = String(process.env.POLLINATIONS_API_KEY || '').trim();
    const hasKey = isConfiguredSecret(apiKey);
    const model = String(process.env.POLLINATIONS_IMAGE_MODEL || '').trim() || 'flux';
    const width = clampInt(process.env.POLLINATIONS_IMAGE_WIDTH, 256, 1536, 1024);
    const height = clampInt(process.env.POLLINATIONS_IMAGE_HEIGHT, 256, 1536, 1024);
    const seed = Math.floor(Math.random() * 2147483647);

    const encodedPrompt = encodeURIComponent(prompt);
    const baseParams = {
      model,
      width,
      height,
      seed,
      nologo: 'true',
    };

    const attempts = hasKey
      ? [
          {
            url: `https://gen.pollinations.ai/image/${encodedPrompt}`,
            headers: { Authorization: `Bearer ${apiKey}` },
          },
        ]
      : [
          {
            url: `https://image.pollinations.ai/prompt/${encodedPrompt}`,
            headers: {},
          },
          {
            url: `https://gen.pollinations.ai/image/${encodedPrompt}`,
            headers: {},
          },
        ];

    let lastErr = null;
    for (const attempt of attempts) {
      try {
        const res = await this.httpClient.get(attempt.url, {
          params: baseParams,
          headers: {
            Accept: 'image/*',
            'User-Agent': 'bot-mess/1.0',
            ...attempt.headers,
          },
          responseType: 'arraybuffer',
          timeout: 45000,
          validateStatus: () => true,
        });

        if (res.status >= 400) {
          const msg = extractHttpErrorMessage(res.status, res.data, 'Pollinations.ai');
          const err = new Error(msg);
          err.status = res.status;
          throw err;
        }

        const buf = Buffer.from(res.data);
        return await this.normalizeImageOutput(buf, 'pollinations', model);
      } catch (err) {
        lastErr = err;
      }
    }

    throw lastErr || new Error('Pollinations.ai tạo ảnh thất bại');
  }

  // ==========================================
  // 3. NVIDIA NIM
  // ==========================================
  async generateWithNvidia(prompt) {
    const apiKey = String(process.env.NVIDIA_API_KEY || '').trim();
    if (!isConfiguredSecret(apiKey)) {
      const err = new Error('Chưa cấu hình NVIDIA_API_KEY');
      err.skipCircuitBreaker = true;
      throw err;
    }

    const model =
      String(process.env.NVIDIA_IMAGE_MODEL || '').trim() ||
      'black-forest-labs/flux.1-schnell';
    const customEndpoint = String(process.env.NVIDIA_IMAGE_ENDPOINT || '').trim();
    const url = customEndpoint || `https://ai.api.nvidia.com/v1/genai/${model}`;

    const isFlux = /flux/i.test(model);
    const isSchnell = /schnell/i.test(model);
    const seed = Math.floor(Math.random() * 2147483647);
    const width = clampInt(process.env.NVIDIA_IMAGE_WIDTH, 256, 1536, 1024);
    const height = clampInt(process.env.NVIDIA_IMAGE_HEIGHT, 256, 1536, 1024);

    let payload;
    if (isFlux) {
      const steps = clampInt(process.env.NVIDIA_IMAGE_STEPS, 1, 50, isSchnell ? 4 : 25);
      payload = {
        prompt,
        width,
        height,
        seed,
        steps,
      };
      if (!isSchnell) {
        payload.mode = 'base';
        payload.cfg_scale = 3.5;
      }
    } else {
      const steps = clampInt(process.env.NVIDIA_IMAGE_STEPS, 1, 50, 30);
      payload = {
        prompt,
        cfg_scale: 5,
        aspect_ratio: '1:1',
        seed,
        steps,
        negative_prompt: '',
      };
    }

    const res = await this.httpClient.post(url, payload, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      timeout: 55000,
      validateStatus: () => true,
    });

    if (res.status >= 400) {
      const msg = extractHttpErrorMessage(res.status, res.data, 'NVIDIA NIM');
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }

    const data = typeof res.data === 'object' ? res.data : safeParseJsonBuffer(res.data);
    const b64 =
      data?.artifacts?.[0]?.base64 ||
      data?.image ||
      data?.data?.[0]?.b64_json ||
      null;

    if (!b64 || typeof b64 !== 'string') {
      throw new Error('NVIDIA NIM không trả về dữ liệu ảnh base64');
    }

    const imgBuffer = Buffer.from(b64, 'base64');
    return this.normalizeImageOutput(imgBuffer, 'nvidia', model);
  }

  // ==========================================
  // 4. AI HORDE (STABLE HORDE)
  // ==========================================
  async resolveAiHordeModel() {
    const configured = String(process.env.AIHORDE_MODEL || '').trim();
    if (configured) return configured;

    const now = Date.now();
    if (
      this.aiHordeModelsCache.models.length > 0 &&
      now - this.aiHordeModelsCache.ts < AIHORDE_MODELS_CACHE_TTL_MS
    ) {
      return this.aiHordeModelsCache.models[0];
    }

    try {
      const res = await this.httpClient.get('https://aihorde.net/api/v2/status/models', {
        params: { type: 'image' },
        headers: { 'Client-Agent': 'bot-mess:1.0:taoanh' },
        timeout: 10000,
        validateStatus: () => true,
      });

      if (res.status === 200 && Array.isArray(res.data)) {
        const active = res.data.filter((m) => m && m.name && Number(m.count) > 0);
        if (active.length > 0) {
          const fluxSchnell = active
            .filter((m) => /flux.*schnell/i.test(m.name))
            .sort((a, b) => (a.eta || 9999) - (b.eta || 9999) || b.count - a.count);

          const fastOther = active
            .filter((m) => !/inpainting|controlnet|pix2pix/i.test(m.name))
            .sort((a, b) => (a.eta || 9999) - (b.eta || 9999) || b.count - a.count);

          const ranked = [
            ...fluxSchnell.map((m) => m.name),
            ...fastOther.map((m) => m.name),
          ].slice(0, 10);

          if (ranked.length > 0) {
            this.aiHordeModelsCache = { ts: now, models: ranked };
            return ranked[0];
          }
        }
      }
    } catch (_) {
      // Fallback sang tên model mặc định phổ biến nhất
    }

    return 'Flux.1-Schnell fp8 (Compact)';
  }

  async cancelAiHordeJob(jobId, apiKey) {
    if (!jobId) return;
    try {
      await this.httpClient.delete(`https://aihorde.net/api/v2/generate/status/${encodeURIComponent(jobId)}`, {
        headers: {
          apikey: apiKey,
          'Client-Agent': 'bot-mess:1.0:taoanh',
        },
        timeout: 5000,
        validateStatus: () => true,
      });
    } catch (_) {}
  }

  async generateWithAiHorde(prompt) {
    const rawKey = String(process.env.AIHORDE_API_KEY || '').trim();
    const apiKey = isConfiguredSecret(rawKey) ? rawKey : '0000000000';
    const isAnonymous = apiKey === '0000000000';

    const modelName = await this.resolveAiHordeModel();
    const isFlux = /flux/i.test(modelName);

    // Anonymous key có trần kudos thấp: giữ mặc định 512x512 để không bị từ chối vì vượt hạn mức kudos
    const defaultDim = isAnonymous ? 512 : 1024;
    const width = alignToMultiple(process.env.AIHORDE_WIDTH || defaultDim, 64, 256, isAnonymous ? 576 : 1024);
    const height = alignToMultiple(process.env.AIHORDE_HEIGHT || defaultDim, 64, 256, isAnonymous ? 576 : 1024);
    const steps = isFlux
      ? clampInt(process.env.AIHORDE_STEPS, 1, 8, 4)
      : clampInt(process.env.AIHORDE_STEPS, 10, 30, 20);
    const timeoutMs = clampInt(process.env.AIHORDE_TIMEOUT_MS, 15000, 180000, 75000);

    const submitPayload = {
      prompt,
      params: {
        sampler_name: isFlux ? 'k_euler' : 'k_euler_a',
        steps,
        cfg_scale: isFlux ? 1 : 7,
        karras: !isFlux,
        width,
        height,
        n: 1,
      },
      nsfw: false,
      censor_nsfw: true,
      models: [modelName],
      r2: true,
    };

    const headers = {
      apikey: apiKey,
      'Client-Agent': 'bot-mess:1.0:taoanh',
      'Content-Type': 'application/json',
    };

    const submitRes = await this.httpClient.post(
      'https://aihorde.net/api/v2/generate/async',
      submitPayload,
      { headers, timeout: 15000, validateStatus: () => true }
    );

    if (submitRes.status >= 400 || !submitRes.data?.id) {
      const msg = extractHttpErrorMessage(submitRes.status, submitRes.data, 'AI Horde submit');
      const err = new Error(msg);
      err.status = submitRes.status;
      throw err;
    }

    const jobId = submitRes.data.id;
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      await sleep(this.aiHordePollIntervalMs);

      const checkRes = await this.httpClient.get(
        `https://aihorde.net/api/v2/generate/check/${encodeURIComponent(jobId)}`,
        {
          headers: { 'Client-Agent': 'bot-mess:1.0:taoanh' },
          timeout: 10000,
          validateStatus: () => true,
        }
      );

      if (checkRes.status >= 400) {
        await this.cancelAiHordeJob(jobId, apiKey);
        throw new Error(extractHttpErrorMessage(checkRes.status, checkRes.data, 'AI Horde check'));
      }

      const check = checkRes.data || {};
      if (check.faulted || check.is_possible === false) {
        await this.cancelAiHordeJob(jobId, apiKey);
        throw new Error('AI Horde không có worker khả dụng cho model đã chọn');
      }

      if (check.done) {
        const statusRes = await this.httpClient.get(
          `https://aihorde.net/api/v2/generate/status/${encodeURIComponent(jobId)}`,
          {
            headers: { 'Client-Agent': 'bot-mess:1.0:taoanh' },
            timeout: 15000,
            validateStatus: () => true,
          }
        );

        if (statusRes.status >= 400) {
          throw new Error(extractHttpErrorMessage(statusRes.status, statusRes.data, 'AI Horde status'));
        }

        const gen = statusRes.data?.generations?.[0];
        if (!gen || !gen.img) {
          throw new Error('AI Horde hoàn tất nhưng không trả về ảnh');
        }
        if (gen.censored) {
          throw new Error('AI Horde đã chặn ảnh do bộ lọc an toàn (NSFW)');
        }

        let imgBuffer;
        if (typeof gen.img === 'string' && /^https?:\/\//i.test(gen.img)) {
          const dlRes = await this.httpClient.get(gen.img, {
            responseType: 'arraybuffer',
            timeout: 20000,
            validateStatus: () => true,
          });
          if (dlRes.status >= 400) {
            throw new Error(`AI Horde tải ảnh từ R2 thất bại (HTTP ${dlRes.status})`);
          }
          imgBuffer = Buffer.from(dlRes.data);
        } else {
          imgBuffer = Buffer.from(String(gen.img), 'base64');
        }

        return this.normalizeImageOutput(imgBuffer, 'aihorde', gen.model || modelName);
      }
    }

    await this.cancelAiHordeJob(jobId, apiKey);
    throw new Error(`AI Horde quá thời gian chờ (${Math.round(timeoutMs / 1000)}s)`);
  }

  // ==========================================
  // 5. LOCAL COMFYUI (Tùy chọn nếu thêm "comfy" vào IMAGE_PROVIDER_ORDER)
  // ==========================================
  async generateWithComfy(prompt) {
    const comfy = require(path.resolve(__dirname, '../ai/comfy'));
    const rawBuffer = await comfy.generateImage(prompt, 0);
    return this.normalizeImageOutput(rawBuffer, 'comfy', 'ComfyUI-Local');
  }

  async runProvider(providerName, prompt) {
    switch (providerName) {
      case 'cloudflare':
        return this.generateWithCloudflare(prompt);
      case 'pollinations':
        return this.generateWithPollinations(prompt);
      case 'nvidia':
        return this.generateWithNvidia(prompt);
      case 'aihorde':
        return this.generateWithAiHorde(prompt);
      case 'comfy':
        return this.generateWithComfy(prompt);
      default:
        throw new Error(`Không hỗ trợ provider: ${providerName}`);
    }
  }

  /**
   * Tạo ảnh với chuỗi fallback theo thứ tự cấu hình (mặc định: cloudflare -> pollinations -> nvidia -> aihorde).
   * @param {string} prompt
   * @param {{ provider?: string|null }} [options]
   * @returns {Promise<{ buffer: Buffer, ext: string, mimeType: string, provider: string, model: string, attempts: Array<{provider: string, ok: boolean, error?: string}> }>}
   */
  async generateImage(prompt, options = {}) {
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) {
      throw new Error('Prompt tạo ảnh không được để trống');
    }

    const maxLen = clampInt(process.env.IMAGE_MAX_PROMPT_LENGTH, 50, 2048, 1000);
    const trimmedPrompt = cleanPrompt.slice(0, maxLen);

    const order = this.getProviderOrder(options.provider || null);
    const attempts = [];
    const bypassBreaker = Boolean(options.provider);

    for (const provider of order) {
      if (!bypassBreaker && this.isCircuitOpen(provider)) {
        const rec = this.circuitBreakers.get(provider);
        attempts.push({
          provider,
          ok: false,
          skipped: true,
          error: `Circuit breaker đang mở (${rec?.reason || 'lỗi gần đây'})`,
        });
        continue;
      }

      try {
        const result = await this.runProvider(provider, trimmedPrompt);
        this.resetCircuit(provider);
        attempts.push({ provider, ok: true });
        return {
          ...result,
          attempts,
        };
      } catch (err) {
        const errMsg = err?.message || String(err);
        attempts.push({ provider, ok: false, error: errMsg });
        if (!err?.skipCircuitBreaker) {
          const isRateLimit = err?.status === 429 || /rate limit|quota|neurons|429/i.test(errMsg);
          const cooldownMs = isRateLimit
            ? Math.max(this.getCircuitBreakerMs(), 5 * 60 * 1000)
            : this.getCircuitBreakerMs();
          this.tripCircuit(provider, errMsg, cooldownMs);
        }
        console.warn(`[ImageGenerationService] Provider "${provider}" thất bại: ${errMsg}`);
      }
    }

    const summary = attempts
      .map((a) => `${a.provider}: ${a.error || 'failed'}`)
      .join(' | ');
    const finalErr = new Error(`Tất cả provider tạo ảnh đều thất bại (${summary})`);
    finalErr.attempts = attempts;
    throw finalErr;
  }
}

module.exports = new ImageGenerationService();
module.exports.ImageGenerationService = ImageGenerationService;
module.exports.DEFAULT_PROVIDER_ORDER = DEFAULT_PROVIDER_ORDER;
module.exports.detectImageType = detectImageType;
