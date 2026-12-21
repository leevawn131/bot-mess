const fs = require("fs");
const path = require("path");
const { getThreadInfoCached } = require("../utils/threadInfo");
const { execute } = require("../utils/database");

const ANTITHUHOI_DIR = path.join(__dirname, "../../cache/antithuhoi");
const SETTINGS_PATH = path.join(ANTITHUHOI_DIR, "settings.json");
const MESSAGE_LIMIT = 15;

function ensureDir() {
  if (!fs.existsSync(ANTITHUHOI_DIR)) {
    fs.mkdirSync(ANTITHUHOI_DIR, { recursive: true });
  }
}

// Đọc cài đặt (có cache RAM mtime/3s để không block event loop trên mọi tin nhắn)
let _settingsCache = null;
let _settingsMtimeMs = 0;
let _settingsCheckedAt = 0;

function getSettings() {
  const now = Date.now();
  if (_settingsCache && now - _settingsCheckedAt < 3000) {
    return _settingsCache;
  }
  _settingsCheckedAt = now;
  ensureDir();
  try {
    if (fs.existsSync(SETTINGS_PATH)) {
      const st = fs.statSync(SETTINGS_PATH);
      if (_settingsCache && st.mtimeMs === _settingsMtimeMs) {
        return _settingsCache;
      }
      _settingsMtimeMs = st.mtimeMs;
      _settingsCache = JSON.parse(fs.readFileSync(SETTINGS_PATH, "utf8")) || {};
      return _settingsCache;
    }
  } catch {}
  _settingsCache = {};
  return _settingsCache;
}

// Lấy file lưu tin nhắn
function getThreadMessageFile(threadID) {
  ensureDir();
  return path.join(ANTITHUHOI_DIR, `messages_${threadID}.json`);
}

// Đọc danh sách tin nhắn
function getSavedMessages(threadID) {
  const file = getThreadMessageFile(threadID);
  try {
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    }
  } catch {}
  return [];
}

// Tìm tin nhắn bị gỡ
function findDeletedMessage(threadID, messageID) {
  const messages = getSavedMessages(threadID);
  return messages.find((m) => m.messageID === messageID);
}

// Format thời gian
function formatTime(timestamp) {
  const date = new Date(timestamp);
  return date.toLocaleString("vi-VN");
}

function normalizeTimestamp(rawTs) {
  const n = Number(rawTs);
  if (!Number.isFinite(n) || n <= 0) return Date.now();
  // Một số event trả giây thay vì mili-giây
  if (n < 1e12) return n * 1000;
  return n;
}

async function resolveSenderName(
  api,
  threadID,
  senderID,
  fallbackName = "Unknown",
) {
  if (!senderID) return fallbackName;
  const sID = String(senderID);

  try {
    if (typeof getThreadInfoCached === "function") {
      const threadInfo = await getThreadInfoCached(api, String(threadID || ""));
      const memberInfo = Array.isArray(threadInfo?.userInfo)
        ? threadInfo.userInfo
        : [];
      const found = memberInfo.find((u) => String(u.id) === sID);
      if (found?.name) return found.name;
    }
  } catch {}

  if (global.data?.userName?.has(sID)) {
    return global.data.userName.get(sID);
  }

  try {
    const rows = await execute("SELECT name FROM messenger_users WHERE psid = ? AND name != 'Người dùng' AND name != '' LIMIT 1", [sID]);
    if (rows && rows[0] && rows[0].name) {
      if (global.data?.userName) global.data.userName.set(sID, rows[0].name);
      return rows[0].name;
    }
  } catch {}

  try {
    const userInfo = await api.getUserInfo(sID);
    const info = userInfo && userInfo[sID];
    if (info && info.name) {
      if (global.data?.userName) global.data.userName.set(sID, info.name);
      return info.name;
    }
  } catch {}

  return fallbackName;
}

function summarizeAttachments(event) {
  if (event && typeof event.forcedFetchSummary === "string" && event.forcedFetchSummary.trim()) {
    return event.forcedFetchSummary.trim();
  }
  const list = Array.isArray(event?.attachments) ? event.attachments : [];
  if (list.length === 0) return "";
  const first = list[0] || {};
  const type = String(first.type || "").toLowerCase();
  if (type === "view_once" || first.isViewOnce) return "Đã gửi ảnh/video xem 1 lần";
  if (type === "unsupported_xma" || first.isUnsupported) return "Đã gửi thẻ tin nhắn mobile";
  if (type === "photo" || type === "animated_image") return list.length > 1 ? `Đã gửi ${list.length} ảnh` : "Đã gửi ảnh";
  if (type === "video") return "Đã gửi video";
  if (type === "audio") return "Đã gửi tin nhắn thoại";
  if (type === "sticker") return "Đã gửi nhãn dán (sticker)";
  if (type === "share") return first.title ? `Đã gửi chia sẻ: ${first.title}` : "Đã gửi liên kết/chia sẻ";
  if (type === "file") return "Đã gửi tệp tin";
  return "";
}

async function appendMessageSnapshot(api, event) {
  if (!event.threadID || !event.messageID) return;

  const botID = String(api.getCurrentUserID());
  const senderID = String(event.senderID || "");
  if (!senderID || senderID === botID) return;

  const body = String(event.body || "").trim();
  const attachments = Array.isArray(event.attachments) ? event.attachments.length : 0;
  if (!body && attachments === 0) return;
  const attachmentSummary = summarizeAttachments(event);

  const messages = getSavedMessages(event.threadID);
  const senderName = await resolveSenderName(
    api,
    event.threadID,
    senderID,
    String(event.senderName || "Unknown"),
  );

  messages.push({
    messageID: event.messageID,
    senderID,
    senderName,
    body,
    timestamp: Number(event.timestamp) || Date.now(),
    attachments,
    attachmentSummary,
  });

  while (messages.length > MESSAGE_LIMIT) {
    messages.shift();
  }

  const file = getThreadMessageFile(event.threadID);
  fs.writeFileSync(file, JSON.stringify(messages, null, 2));
}

module.exports = {
  name: "messageDeleted",
  eventType: ["message", "message_unsend"],

  run: async function(Obj) { return this.execute(Obj); },
    execute: async ({ api, event }) => {
    if (!event.threadID) return;

    // Bỏ qua ngay từ đầu nếu nhóm này chưa bật antithuhoi (tránh ghi snapshot ra đĩa ở mọi tin nhắn!)
    const settings = getSettings();
    if (!settings[event.threadID]) {
      return;
    }

    if (event.type === "message") {
      try {
        await appendMessageSnapshot(api, event);
      } catch (err) {
        console.error("❌ Lỗi cập nhật snapshot antithuhoi:", err);
      }
      return;
    }

    try {
      // Xác định messageID từ event
      let messageID = null;

      // Cách 1: event.messageID (thông thường)
      if (event.messageID) {
        messageID = event.messageID;
      }
      // Cách 2: event.message (một số event)
      else if (event.message) {
        messageID = event.message;
      }
      // Cách 3: event.args[0] (nếu có)
      else if (event.args && event.args[0]) {
        messageID = event.args[0];
      }

      if (!messageID) {
        console.log("⚠️ Không thể xác định messageID từ event unsend");
        return;
      }

      console.log(`🔍 [ANTITHUHOI] Phát hiện gỡ tin nhắn: ${messageID}`);

      // Tìm tin nhắn trong danh sách đã lưu
      const deletedMsg = findDeletedMessage(event.threadID, messageID);

      if (deletedMsg) {
        const unsendTimestamp = normalizeTimestamp(event.timestamp);
        const timeDelete = formatTime(unsendTimestamp);
        const senderID = String(event.senderID || deletedMsg.senderID || "");
        const botID = String(api.getCurrentUserID());
        if (senderID && senderID === botID) {
          return;
        }
        const fallbackName =
          deletedMsg.senderName || (senderID ? `UID: ${senderID}` : "Unknown");
        const senderName = await resolveSenderName(
          api,
          event.threadID,
          senderID,
          fallbackName,
        );
        const hasBody = Boolean(deletedMsg.body && String(deletedMsg.body).trim());
        const summaryLabel = deletedMsg.attachmentSummary ? String(deletedMsg.attachmentSummary).trim() : "";
        const contentDisplay = hasBody
          ? `"${deletedMsg.body}"`
          : (summaryLabel ? `[${summaryLabel}]` : `""`);
        const attachmentText =
          deletedMsg.attachments > 0 && (hasBody || !summaryLabel)
            ? `\n📎 Kèm ${deletedMsg.attachments} tệp đính kèm${summaryLabel ? ` (${summaryLabel})` : ""}`
            : "";

        const noticeMsg =
          `🚨 TIN NHẮN BỊ GỠ!\n\n` +
          `👤 Người gửi: ${senderName}\n` +
          `🕒 Thời gian gỡ: ${timeDelete}\n` +
          `📝 Nội dung: ${contentDisplay}${attachmentText}`;

        api.sendMessage(noticeMsg, event.threadID);
        console.log(`✅ [ANTITHUHOI] Đã nhắc lại tin nhắn bị gỡ`);
      } else {
        console.log(`ℹ️ [ANTITHUHOI] Tin nhắn không có trong danh sách lưu`);
      }
    } catch (err) {
      console.error("❌ Lỗi antithuhoi event:", err);
    }
  },
};
