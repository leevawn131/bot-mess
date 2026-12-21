'use strict';

const fs = require('fs');
const path = require('path');
const imageService = require(path.resolve(__dirname, '../../../src/services/ImageGenerationService'));

const CACHE_DIR = path.resolve(__dirname, '../../../cache/taoanh');
const STALE_FILE_TTL_MS = 30 * 60 * 1000;
const MAX_COOLDOWN_ENTRIES = 500;

const PROVIDER_ALIASES = {
  cf: 'cloudflare',
  cloudflare: 'cloudflare',
  poli: 'pollinations',
  pollinations: 'pollinations',
  nv: 'nvidia',
  nim: 'nvidia',
  nvidia: 'nvidia',
  horde: 'aihorde',
  aihorde: 'aihorde',
  comfy: 'comfy',
};

const PROVIDER_DISPLAY_NAMES = {
  cloudflare: 'Cloudflare Workers AI',
  pollinations: 'Pollinations.ai',
  nvidia: 'NVIDIA NIM',
  aihorde: 'AI Horde',
  comfy: 'ComfyUI Local',
};

global.activeTaoanhStreams = global.activeTaoanhStreams || new Set();
const userCooldowns = new Map();

function getCooldownMs() {
  const n = parseInt(String(process.env.IMAGE_COOLDOWN_MS || '15000'), 10);
  if (!Number.isFinite(n) || n < 0) return 15000;
  return n;
}

function checkAndSetCooldown(senderID) {
  const cooldownMs = getCooldownMs();
  if (cooldownMs <= 0 || !senderID) return { ok: true, waitSec: 0 };

  const now = Date.now();
  const key = String(senderID);
  const lastTs = userCooldowns.get(key) || 0;
  const elapsed = now - lastTs;

  if (elapsed < cooldownMs) {
    return {
      ok: false,
      waitSec: Math.ceil((cooldownMs - elapsed) / 1000),
    };
  }

  if (userCooldowns.size >= MAX_COOLDOWN_ENTRIES) {
    for (const [k, ts] of userCooldowns.entries()) {
      if (now - ts >= cooldownMs) userCooldowns.delete(k);
    }
    if (userCooldowns.size >= MAX_COOLDOWN_ENTRIES) {
      const oldestKey = userCooldowns.keys().next().value;
      if (oldestKey) userCooldowns.delete(oldestKey);
    }
  }

  userCooldowns.set(key, now);
  return { ok: true, waitSec: 0 };
}

async function cleanupStaleCacheFiles() {
  try {
    const entries = await fs.promises.readdir(CACHE_DIR);
    const now = Date.now();
    for (const name of entries) {
      const fullPath = path.resolve(CACHE_DIR, name);
      if (global.activeTaoanhStreams.has(fullPath)) continue;
      try {
        const st = await fs.promises.stat(fullPath);
        if (st.isFile() && now - st.mtimeMs > STALE_FILE_TTL_MS) {
          if (!global.activeTaoanhStreams.has(fullPath)) {
            await fs.promises.unlink(fullPath).catch(() => {});
          }
        }
      } catch (_) {}
    }
  } catch (_) {}
}

function parseArgs(args) {
  const list = Array.isArray(args) ? [...args] : [];
  let providerOverride = null;

  if (list[0] === '-p' || list[0] === '--provider') {
    const rawProvider = String(list[1] || '').trim().toLowerCase();
    providerOverride = PROVIDER_ALIASES[rawProvider] || rawProvider || null;
    list.splice(0, 2);
  } else if (list[0] && list[0].startsWith('--provider=')) {
    const rawProvider = list[0].slice('--provider='.length).trim().toLowerCase();
    providerOverride = PROVIDER_ALIASES[rawProvider] || rawProvider || null;
    list.shift();
  }

  return {
    providerOverride,
    prompt: list.join(' ').trim(),
  };
}

function formatStatusReport(prefix) {
  const statuses = imageService.getProviderStatuses();
  const lines = [
    '🖼️ Trạng thái tạo ảnh AI (thứ tự fallback):',
    '━━━━━━━━━━━━━━━━━━━━',
  ];

  statuses.forEach((s, idx) => {
    const label = PROVIDER_DISPLAY_NAMES[s.provider] || s.provider;
    let icon = '✅';
    let extra = s.note;
    if (!s.configured) {
      icon = '⚠️';
    } else if (s.breakerOpen) {
      icon = '🔌';
      extra = `Tạm ngắt (${s.breakerReason || 'lỗi gần đây'})`;
    }
    lines.push(`${idx + 1}. ${icon} ${label} [${s.provider}] — ${extra}`);
  });

  lines.push('━━━━━━━━━━━━━━━━━━━━');
  lines.push(`💡 Dùng: ${prefix}taoanh <mô tả ảnh>`);
  lines.push(`🔧 Test từng nguồn: ${prefix}taoanh -p cf|poli|nim|horde <mô tả>`);
  return lines.join('\n');
}

module.exports = {
  name: 'taoanh',
  aliases: ['createimage', 'genimg', 've'],
  description: 'Tạo ảnh AI bằng prompt (Cloudflare → Pollinations → NVIDIA NIM → AI Horde)',
  usage: '[mô tả ảnh | -p cf/poli/nim/horde <mô tả> | status]',
  credits: 'Antigravity',

  execute: async ({ api, event, args, config }) => {
    const { threadID, messageID, senderID } = event || {};
    const prefix = config?.prefix || '!';

    if (!args || args.length === 0) {
      return api.sendMessage(
        `🎨 Dùng: ${prefix}taoanh <mô tả ảnh>\n` +
          `Ví dụ: ${prefix}taoanh a cyberpunk cat riding a neon motorcycle at night\n` +
          `🔧 Test 1 nguồn cụ thể: ${prefix}taoanh -p cf|poli|nim|horde <mô tả>\n` +
          `📊 Xem trạng thái key/fallback: ${prefix}taoanh status`,
        threadID,
        undefined,
        messageID
      );
    }

    if (args.length === 1 && ['status', 'list', 'check'].includes(String(args[0]).toLowerCase())) {
      return api.sendMessage(formatStatusReport(prefix), threadID, undefined, messageID);
    }

    const { providerOverride, prompt } = parseArgs(args);
    if (!prompt) {
      return api.sendMessage(
        `⚠️ Vui lòng nhập mô tả ảnh!\nVí dụ: ${prefix}taoanh a serene Japanese shrine in autumn`,
        threadID,
        undefined,
        messageID
      );
    }

    const cd = checkAndSetCooldown(senderID);
    if (!cd.ok) {
      return api.sendMessage(
        `⏳ Đợi ${cd.waitSec}s rồi tạo ảnh tiếp để tránh chạm giới hạn API nhé!`,
        threadID,
        undefined,
        messageID
      );
    }

    const targetNote = providerOverride
      ? ` (${PROVIDER_DISPLAY_NAMES[providerOverride] || providerOverride})`
      : '';
    api.sendMessage(`🎨 Đang tạo ảnh${targetNote}...`, threadID, undefined, messageID);

    cleanupStaleCacheFiles().catch(() => {});

    let tempFilePath = null;
    let stream = null;
    let streamClosed = false;
    let sendDone = false;

    const releaseAndDelete = () => {
      if (!tempFilePath) return;
      const target = tempFilePath;
      global.activeTaoanhStreams.delete(target);
      const t = setTimeout(() => {
        if (!global.activeTaoanhStreams.has(target)) {
          fs.promises.unlink(target).catch(() => {});
        }
      }, 5000);
      if (typeof t.unref === 'function') t.unref();
    };

    try {
      const result = await imageService.generateImage(prompt, {
        provider: providerOverride,
      });

      await fs.promises.mkdir(CACHE_DIR, { recursive: true });

      const ext = result.ext || 'jpg';
      tempFilePath = path.resolve(
        CACHE_DIR,
        `taoanh_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`
      );
      global.activeTaoanhStreams.add(tempFilePath);
      await fs.promises.writeFile(tempFilePath, result.buffer);

      stream = fs.createReadStream(tempFilePath);
      const onStreamDone = () => {
        if (streamClosed) return;
        streamClosed = true;
        if (sendDone) releaseAndDelete();
      };

      stream.once('close', onStreamDone);
      stream.once('end', onStreamDone);
      stream.once('error', onStreamDone);

      const providerLabel = PROVIDER_DISPLAY_NAMES[result.provider] || result.provider;
      await api.sendMessage(
        {
          body: `🎨 Ảnh của bạn đây!\n🤖 Nguồn: ${providerLabel} (${result.model})`,
          attachment: stream,
        },
        threadID,
        undefined,
        messageID
      );
    } catch (error) {
      console.error('[Command taoanh] Error:', error?.message || error);
      const detail = String(error?.message || 'Không thể tạo ảnh').slice(0, 350);
      await api.sendMessage(
        `❌ Tạo ảnh thất bại!\n📋 Chi tiết: ${detail}\n💡 Dùng "${prefix}taoanh status" để kiểm tra cấu hình provider.`,
        threadID,
        undefined,
        messageID
      );
    } finally {
      sendDone = true;
      if (tempFilePath) {
        if (!stream || streamClosed || stream.destroyed) {
          releaseAndDelete();
        } else {
          const fallbackTimer = setTimeout(() => {
            if (stream && stream.bytesRead === 0 && !streamClosed) {
              try { stream.destroy(); } catch (_) {}
            }
            if (!stream || streamClosed || stream.destroyed) {
              releaseAndDelete();
            }
          }, 60000);
          if (typeof fallbackTimer.unref === 'function') fallbackTimer.unref();
        }
      }
    }
  },
};
