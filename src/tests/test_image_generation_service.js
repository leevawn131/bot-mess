'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT = path.resolve(__dirname, '../..');
const { ImageGenerationService, DEFAULT_PROVIDER_ORDER, detectImageType } = require(
  path.resolve(ROOT, 'src/services/ImageGenerationService')
);

async function createSampleBuffers() {
  // Tạo ảnh noise 64x64 để sau khi nén PNG/JPEG/WebP vẫn có dung lượng thực tế (>1KB)
  const w = 64;
  const h = 64;
  const raw = Buffer.alloc(w * h * 3);
  for (let i = 0; i < raw.length; i++) {
    raw[i] = (i * 73 + 41) & 0xff;
  }

  const base = sharp(raw, { raw: { width: w, height: h, channels: 3 } });
  const pngBuf = await base.clone().png().toBuffer();
  const jpgBuf = await base.clone().jpeg({ quality: 90 }).toBuffer();
  const webpBuf = await base.clone().webp({ quality: 90 }).toBuffer();

  return { pngBuf, jpgBuf, webpBuf };
}

function saveAndResetEnv(overrides = {}) {
  const keys = [
    'IMAGE_PROVIDER_ORDER',
    'IMAGE_COOLDOWN_MS',
    'IMAGE_CIRCUIT_BREAKER_MS',
    'CLOUDFLARE_ACCOUNT_ID',
    'CLOUDFLARE_API_TOKEN',
    'CLOUDFLARE_IMAGE_MODEL',
    'CLOUDFLARE_IMAGE_STEPS',
    'POLLINATIONS_API_KEY',
    'POLLINATIONS_IMAGE_MODEL',
    'POLLINATIONS_IMAGE_WIDTH',
    'POLLINATIONS_IMAGE_HEIGHT',
    'NVIDIA_API_KEY',
    'NVIDIA_IMAGE_MODEL',
    'NVIDIA_IMAGE_STEPS',
    'NVIDIA_IMAGE_WIDTH',
    'NVIDIA_IMAGE_HEIGHT',
    'AIHORDE_API_KEY',
    'AIHORDE_MODEL',
    'AIHORDE_WIDTH',
    'AIHORDE_HEIGHT',
    'AIHORDE_STEPS',
    'AIHORDE_TIMEOUT_MS',
  ];
  const backup = {};
  for (const k of keys) {
    backup[k] = process.env[k];
    delete process.env[k];
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v !== undefined && v !== null) process.env[k] = String(v);
  }
  return () => {
    for (const k of keys) {
      if (backup[k] === undefined) delete process.env[k];
      else process.env[k] = backup[k];
    }
  };
}

async function runTests() {
  const { pngBuf, jpgBuf, webpBuf } = await createSampleBuffers();

  // 1. Kiểm tra thứ tự fallback mặc định
  {
    const restore = saveAndResetEnv();
    try {
      const svc = new ImageGenerationService();
      assert.deepStrictEqual(svc.getProviderOrder(), [
        'cloudflare',
        'pollinations',
        'nvidia',
        'aihorde',
      ]);
      assert.deepStrictEqual(DEFAULT_PROVIDER_ORDER, [
        'cloudflare',
        'pollinations',
        'nvidia',
        'aihorde',
      ]);
      console.log('  ✅ Test 1: Thứ tự fallback mặc định chuẩn cloudflare -> pollinations -> nvidia -> aihorde');
    } finally {
      restore();
    }
  }

  // 2. Cloudflare Workers AI JSON base64 response
  {
    const restore = saveAndResetEnv({
      CLOUDFLARE_ACCOUNT_ID: 'acc_123',
      CLOUDFLARE_API_TOKEN: 'cf_token_abc',
    });
    try {
      let calledUrl = '';
      let calledBody = null;
      const mockHttp = {
        post: async (url, body) => {
          calledUrl = url;
          calledBody = body;
          return {
            status: 200,
            headers: { 'content-type': 'application/json' },
            data: Buffer.from(
              JSON.stringify({ success: true, result: { image: jpgBuf.toString('base64') } })
            ),
          };
        },
      };
      const svc = new ImageGenerationService({ httpClient: mockHttp });
      const res = await svc.generateImage('cyberpunk city');
      assert.strictEqual(res.provider, 'cloudflare');
      assert.strictEqual(res.ext, 'jpg');
      assert.ok(calledUrl.includes('/accounts/acc_123/ai/run/@cf/black-forest-labs/flux-1-schnell'));
      assert.deepStrictEqual(calledBody, { prompt: 'cyberpunk city', steps: 4 });
      console.log('  ✅ Test 2: Cloudflare Workers AI (JSON base64) hoạt động chuẩn');
    } finally {
      restore();
    }
  }

  // 3. Fallback toàn chuỗi 1 -> 2 -> 3 -> 4 + WebP -> JPG conversion bằng sharp
  {
    const restore = saveAndResetEnv({
      CLOUDFLARE_ACCOUNT_ID: 'acc_123',
      CLOUDFLARE_API_TOKEN: 'cf_token_abc',
      POLLINATIONS_API_KEY: 'sk_test_poli',
      NVIDIA_API_KEY: 'nvapi-test-key',
      AIHORDE_API_KEY: '0000000000',
    });
    try {
      const calls = [];
      let checkCount = 0;
      const mockHttp = {
        post: async (url, body) => {
          calls.push(`POST:${url}`);
          if (url.includes('api.cloudflare.com')) {
            return {
              status: 429,
              headers: { 'content-type': 'application/json' },
              data: Buffer.from(JSON.stringify({ errors: [{ message: 'Daily neurons limit exceeded' }] })),
            };
          }
          if (url.includes('ai.api.nvidia.com')) {
            return {
              status: 503,
              data: { detail: 'NIM temporarily overloaded' },
            };
          }
          if (url.includes('aihorde.net/api/v2/generate/async')) {
            assert.strictEqual(body.params.sampler_name, 'k_euler');
            assert.strictEqual(body.params.cfg_scale, 1);
            assert.strictEqual(body.params.width, 512);
            assert.strictEqual(body.params.height, 512);
            return { status: 202, data: { id: 'job-xyz-999' } };
          }
          throw new Error(`Unexpected POST ${url}`);
        },
        get: async (url) => {
          calls.push(`GET:${url}`);
          if (url.includes('gen.pollinations.ai')) {
            // Trả HTML giả mạo 200 (>128 bytes) -> phải bị bắt bởi magic-byte validator và fallback sang NVIDIA!
            return {
              status: 200,
              headers: { 'content-type': 'text/html' },
              data: Buffer.from(`<html><body><h1>Rate limited</h1><p>${'x'.repeat(200)}</p></body></html>`),
            };
          }
          if (url.includes('aihorde.net/api/v2/status/models')) {
            return {
              status: 200,
              data: [
                { name: 'Flux.1-Schnell fp8 (Compact)', count: 8, eta: 12 },
                { name: 'SDXL 1.0', count: 15, eta: 20 },
              ],
            };
          }
          if (url.includes('aihorde.net/api/v2/generate/check/job-xyz-999')) {
            checkCount += 1;
            return { status: 200, data: { done: checkCount >= 2, faulted: false, is_possible: true } };
          }
          if (url.includes('aihorde.net/api/v2/generate/status/job-xyz-999')) {
            return {
              status: 200,
              data: {
                done: true,
                generations: [
                  {
                    img: 'https://r2.aihorde.net/mock-image.webp',
                    model: 'Flux.1-Schnell fp8 (Compact)',
                    censored: false,
                  },
                ],
              },
            };
          }
          if (url === 'https://r2.aihorde.net/mock-image.webp') {
            return { status: 200, data: webpBuf };
          }
          throw new Error(`Unexpected GET ${url}`);
        },
      };

      const svc = new ImageGenerationService({
        httpClient: mockHttp,
        aiHordePollIntervalMs: 10,
      });

      const res = await svc.generateImage('a neon samurai dragon');
      assert.strictEqual(res.provider, 'aihorde');
      assert.strictEqual(res.ext, 'jpg', 'WebP từ AI Horde phải được sharp convert sang JPG');
      assert.strictEqual(detectImageType(res.buffer).ext, 'jpg');
      assert.deepStrictEqual(
        res.attempts.map((a) => `${a.provider}:${a.ok}`),
        ['cloudflare:false', 'pollinations:false', 'nvidia:false', 'aihorde:true']
      );

      // Lần gọi thứ 2: 3 provider lỗi trước đó phải đang ở trạng thái circuit breaker (skipped) -> đi thẳng AI Horde!
      assert.strictEqual(svc.isCircuitOpen('cloudflare'), true);
      assert.strictEqual(svc.isCircuitOpen('pollinations'), true);
      assert.strictEqual(svc.isCircuitOpen('nvidia'), true);
      assert.strictEqual(svc.isCircuitOpen('aihorde'), false);

      checkCount = 0;
      const res2 = await svc.generateImage('second prompt');
      assert.strictEqual(res2.provider, 'aihorde');
      assert.strictEqual(res2.attempts.filter((a) => a.skipped).length, 3);
      console.log('  ✅ Test 3: Fallback 4 tầng + Circuit Breaker + Sharp WebP->JPG hoạt động chính xác');
    } finally {
      restore();
    }
  }

  // 4. NVIDIA NIM response format (artifacts[0].base64) + skip provider thiếu key không trip breaker
  {
    const restore = saveAndResetEnv({
      NVIDIA_API_KEY: 'nvapi-valid-key',
    });
    try {
      const mockHttp = {
        get: async () => ({ status: 401, data: Buffer.from('{"error":"API key required"}') }),
        post: async (url, body) => {
          assert.ok(url.includes('ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-schnell'));
          assert.strictEqual(body.steps, 4);
          return {
            status: 200,
            data: {
              artifacts: [{ base64: pngBuf.toString('base64'), finish_reason: 'SUCCESS' }],
            },
          };
        },
      };
      const svc = new ImageGenerationService({ httpClient: mockHttp });
      const res = await svc.generateImage('astronaut cat');
      assert.strictEqual(res.provider, 'nvidia');
      assert.strictEqual(res.ext, 'png');
      assert.strictEqual(svc.isCircuitOpen('cloudflare'), false, 'Thiếu key không được trip circuit breaker');
      assert.strictEqual(svc.isCircuitOpen('pollinations'), true);
      console.log('  ✅ Test 4: Skip provider thiếu key + NVIDIA NIM (artifacts[0].base64) chuẩn xác');
    } finally {
      restore();
    }
  }

  // 5. Integration test lệnh taoanh.js (status + cooldown + gửi ảnh & dọn file tạm)
  {
    const restore = saveAndResetEnv({
      IMAGE_COOLDOWN_MS: '60000',
      CLOUDFLARE_ACCOUNT_ID: 'acc_secret_should_not_leak',
      CLOUDFLARE_API_TOKEN: 'tok_secret_should_not_leak',
    });
    const imageServiceSingleton = require(path.resolve(ROOT, 'src/services/ImageGenerationService'));
    const origGenerate = imageServiceSingleton.generateImage.bind(imageServiceSingleton);
    try {
      const taoanhCmd = require(path.resolve(ROOT, 'modules/commands/tools/taoanh'));
      const sentMessages = [];
      const mockApi = {
        sendMessage: async (msg, threadID, cb, messageID) => {
          if (msg && typeof msg === 'object' && msg.attachment) {
            // Đọc hết stream như FCA upload thật
            const chunks = [];
            for await (const chunk of msg.attachment) chunks.push(chunk);
            sentMessages.push({
              body: msg.body,
              bytes: Buffer.concat(chunks).length,
              filePath: msg.attachment.path,
              threadID,
              messageID,
            });
          } else {
            sentMessages.push({ body: msg, threadID, messageID });
          }
          if (typeof cb === 'function') cb(null, { messageID: 'mid_1' });
          return { messageID: 'mid_1' };
        },
      };

      // 5a. !taoanh status không được rò rỉ secret
      await taoanhCmd.execute({
        api: mockApi,
        event: { threadID: '1001', messageID: 'm1', senderID: 'u_test_1' },
        args: ['status'],
        config: { prefix: '!' },
      });
      assert.ok(sentMessages[0].body.includes('Cloudflare Workers AI'));
      assert.ok(!sentMessages[0].body.includes('acc_secret_should_not_leak'));
      assert.ok(!sentMessages[0].body.includes('tok_secret_should_not_leak'));

      // 5b. !taoanh -p nim a cat
      let capturedOpts = null;
      imageServiceSingleton.generateImage = async (prompt, opts) => {
        capturedOpts = { prompt, opts };
        return {
          buffer: jpgBuf,
          ext: 'jpg',
          mimeType: 'image/jpeg',
          provider: 'nvidia',
          model: 'black-forest-labs/flux.1-schnell',
          attempts: [{ provider: 'nvidia', ok: true }],
        };
      };

      await taoanhCmd.execute({
        api: mockApi,
        event: { threadID: '1001', messageID: 'm2', senderID: 'u_test_1' },
        args: ['-p', 'nim', 'a', 'cute', 'cat'],
        config: { prefix: '!' },
      });

      assert.deepStrictEqual(capturedOpts, { prompt: 'a cute cat', opts: { provider: 'nvidia' } });
      const imgMsg = sentMessages.find((m) => m.bytes > 0);
      assert.ok(imgMsg, 'Phải gửi được attachment ảnh');
      assert.strictEqual(imgMsg.bytes, jpgBuf.length);
      assert.ok(imgMsg.body.includes('NVIDIA NIM'));

      // 5c. Cooldown chặn request thứ 2 ngay lập tức của cùng user
      sentMessages.length = 0;
      await taoanhCmd.execute({
        api: mockApi,
        event: { threadID: '1001', messageID: 'm3', senderID: 'u_test_1' },
        args: ['another', 'cat'],
        config: { prefix: '!' },
      });
      assert.ok(sentMessages[0].body.includes('Đợi'), 'Phải chặn spam bằng cooldown');

      // Dọn file test tạo ra để sạch workspace
      if (imgMsg.filePath && fs.existsSync(imgMsg.filePath)) {
        fs.unlinkSync(imgMsg.filePath);
      }

      console.log('  ✅ Test 5: Lệnh taoanh.js (status bảo mật, -p alias, gửi stream, cooldown) hoạt động chuẩn');
    } finally {
      imageServiceSingleton.generateImage = origGenerate;
      restore();
    }
  }

  console.log('\n🎉 TẤT CẢ 5 BỘ TEST TẠO ẢNH MULTI-PROVIDER ĐỀU PASS 100%!');
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
