const fs = require("fs");
const path = require("path");
const { checkCooldown } = require("../../utils/cooldown");
const { getBotConfig } = require("../../utils/envConfig");
const { toAdminIdList } = require("../../utils/checkPermission");
const { getThreadInfoCached } = require("../../utils/threadInfo");
const prefix = process.env.BOT_PREFIX || "!";

const {
  getAllMessageStats,
  writeClusterStats,
  saveThreadUndoSnapshot,
  consumeThreadUndoSnapshot,
} = require("../../utils/messageStats");

function readStats(threadID = null) {
  // 1. Ưu tiên đọc trực tiếp từ RAM của Worker Cụm đang phục vụ nhóm này
  if (global.inMemoryMessageStats && typeof global.inMemoryMessageStats === "object") {
    if (threadID) {
      if (global.inMemoryMessageStats[threadID]) {
        return global.inMemoryMessageStats;
      }
    } else {
      return global.inMemoryMessageStats;
    }
  }

  // 2. Nếu có hàm getAllMessageStats từ global hoặc module tiện ích
  if (typeof global.getAllMessageStats === "function") {
    const allStats = global.getAllMessageStats();
    if (threadID && allStats[threadID]) {
      if (global.inMemoryMessageStats && typeof global.inMemoryMessageStats === "object") {
        global.inMemoryMessageStats[threadID] = allStats[threadID];
      }
    }
    return allStats;
  }

  // 3. Fallback đọc và merge tất cả file cache/message_stats_cluster_*.json
  try {
    return getAllMessageStats();
  } catch {
    return {};
  }
}

function writeStats(stats, threadID = null) {
  // 1. Cập nhật trực tiếp vào RAM của Worker Cụm hiện tại
  if (global.inMemoryMessageStats && typeof global.inMemoryMessageStats === "object") {
    if (threadID) {
      if (stats[threadID]) {
        global.inMemoryMessageStats[threadID] = stats[threadID];
      } else {
        delete global.inMemoryMessageStats[threadID];
      }
    } else {
      Object.assign(global.inMemoryMessageStats, stats);
    }
  }

  // 2. Đánh dấu dirty để worker flush hoặc gọi flush nếu có
  if (typeof global.markStatsDirty === "function") {
    global.markStatsDirty();
  }

  // 3. Ghi ngay vào tệp cụm tương ứng
  const clusterId = global.currentClusterId || 1;
  const toWrite = global.inMemoryMessageStats || stats;
  writeClusterStats(clusterId, toWrite);
}

function toDateKeys(now = new Date()) {
  const vnTime = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const year = vnTime.getUTCFullYear();
  const month = String(vnTime.getUTCMonth() + 1).padStart(2, "0");
  const day = String(vnTime.getUTCDate()).padStart(2, "0");
  const dayKey = `${year}-${month}-${day}`;
  const monthKey = `${year}-${month}`;

  const weekDate = new Date(Date.UTC(year, vnTime.getUTCMonth(), vnTime.getUTCDate()));
  const weekDay = (weekDate.getUTCDay() + 6) % 7;
  weekDate.setUTCDate(weekDate.getUTCDate() - weekDay + 3);

  const firstThursday = new Date(Date.UTC(weekDate.getUTCFullYear(), 0, 4));
  const firstWeekDay = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstWeekDay + 3);

  const weekNumber =
    1 + Math.round((weekDate - firstThursday) / (7 * 24 * 60 * 60 * 1000));
  const weekKey = `${weekDate.getUTCFullYear()}-W${String(weekNumber).padStart(2, "0")}`;

  return { dayKey, weekKey, monthKey };
}

function formatMonthLabel(monthKey) {
  const [year, month] = String(monthKey || "").split("-");
  if (!year || !month) return String(monthKey || "");
  return `${month}/${year}`;
}

function formatDateTime(timestamp) {
  if (!timestamp) return "Chưa có dữ liệu";
  const date = new Date(timestamp);
  const vnTime = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const hours = String(vnTime.getUTCHours()).padStart(2, "0");
  const minutes = String(vnTime.getUTCMinutes()).padStart(2, "0");
  const seconds = String(vnTime.getUTCSeconds()).padStart(2, "0");
  const day = String(vnTime.getUTCDate()).padStart(2, "0");
  const month = String(vnTime.getUTCMonth() + 1).padStart(2, "0");
  const year = vnTime.getUTCFullYear();
  return `${hours}:${minutes}:${seconds} ${day}/${month}/${year}`;
}

function normalizeStatEntry(rawEntry) {
  if (typeof rawEntry === "number") {
    return {
      total: Number(rawEntry) || 0,
      daily: {},
      weekly: {},
      monthly: {},
      streak: { current: 0, lastDate: null, lastTime: 0, longest: 0, brokenCount: 0 }
    };
  }

  if (!rawEntry || typeof rawEntry !== "object") {
    return {
      total: 0,
      daily: {},
      weekly: {},
      monthly: {},
      streak: { current: 0, lastDate: null, lastTime: 0, longest: 0, brokenCount: 0 }
    };
  }

  const sanitizeMap = (obj) => {
    if (!obj || typeof obj !== "object") return {};
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      const n = Number(v) || 0;
      if (n > 0) out[k] = n;
    }
    return out;
  };

  return {
    total: Number(rawEntry.total) || 0,
    daily: sanitizeMap(rawEntry.daily),
    weekly: sanitizeMap(rawEntry.weekly),
    monthly: sanitizeMap(rawEntry.monthly),
    streak: {
      current: Number(rawEntry.streak?.current) || 0,
      lastDate: rawEntry.streak?.lastDate || null,
      lastTime: Number(rawEntry.streak?.lastTime) || 0,
      longest: Number(rawEntry.streak?.longest) || 0,
      brokenCount: Number(rawEntry.streak?.brokenCount) || 0
    }
  };
}

function isNextCalendarDay(prevDateStr, curDateStr) {
  if (!prevDateStr || !curDateStr) return false;
  const d1 = new Date(`${prevDateStr}T00:00:00Z`);
  const d2 = new Date(`${curDateStr}T00:00:00Z`);
  if (isNaN(d1.getTime()) || isNaN(d2.getTime())) return false;
  return Math.round((d2.getTime() - d1.getTime()) / (24 * 60 * 60 * 1000)) === 1;
}

function mergeSingleStatEntry(oldRaw, curRaw) {
  const oldE = normalizeStatEntry(oldRaw);
  if (!curRaw || typeof curRaw !== "object") {
    return oldE;
  }
  const curE = normalizeStatEntry(curRaw);

  const mergeMap = (m1, m2) => {
    const out = { ...m1 };
    for (const [k, v] of Object.entries(m2)) {
      out[k] = (Number(out[k]) || 0) + (Number(v) || 0);
    }
    return out;
  };

  let mergedCurrent = oldE.streak.current;
  let mergedLastDate = oldE.streak.lastDate;
  let mergedLastTime = Math.max(oldE.streak.lastTime || 0, curE.streak.lastTime || 0);
  let mergedBroken = Math.max(oldE.streak.brokenCount || 0, curE.streak.brokenCount || 0);

  if (curE.streak.lastDate) {
    if (!oldE.streak.lastDate) {
      mergedCurrent = curE.streak.current;
      mergedLastDate = curE.streak.lastDate;
    } else if (curE.streak.lastDate === oldE.streak.lastDate) {
      mergedCurrent = Math.max(oldE.streak.current, curE.streak.current);
      mergedLastDate = curE.streak.lastDate;
    } else if (isNextCalendarDay(oldE.streak.lastDate, curE.streak.lastDate)) {
      mergedCurrent = oldE.streak.current + Math.max(1, curE.streak.current);
      mergedLastDate = curE.streak.lastDate;
    } else if (curE.streak.lastDate > oldE.streak.lastDate) {
      mergedCurrent = curE.streak.current;
      mergedLastDate = curE.streak.lastDate;
    }
  }

  const mergedLongest = Math.max(
    oldE.streak.longest || 0,
    curE.streak.longest || 0,
    mergedCurrent
  );

  return {
    total: (oldE.total || 0) + (curE.total || 0),
    daily: mergeMap(oldE.daily, curE.daily),
    weekly: mergeMap(oldE.weekly, curE.weekly),
    monthly: mergeMap(oldE.monthly, curE.monthly),
    streak: {
      current: mergedCurrent,
      lastDate: mergedLastDate,
      lastTime: mergedLastTime,
      longest: mergedLongest,
      brokenCount: mergedBroken,
    },
  };
}

function registerUndoReplyContext(sentInfo, threadID, senderID) {
  const mid = sentInfo?.messageID;
  if (!mid) return;
  global.checkttReplyContexts = global.checkttReplyContexts || {};
  global.checkttReplyContexts[mid] = {
    type: "undo_prompt",
    author: String(senderID),
    threadID: String(threadID),
    createdAt: Date.now(),
  };
}

async function handleUndoAction({ api, threadID, messageID }) {
  const clusterId = global.currentClusterId || 1;
  const snapshot = consumeThreadUndoSnapshot(clusterId, threadID);

  if (!snapshot || !snapshot.deletedEntries) {
    return api.sendMessage(
      "📭 Nhóm hiện không có hành động xóa dữ liệu nào trong 24 giờ qua để hoàn tác.",
      threadID,
      messageID
    );
  }

  const stats = readStats(threadID);
  if (!stats[threadID] || typeof stats[threadID] !== "object") {
    stats[threadID] = {};
  }

  let restoredCount = 0;
  for (const [uid, oldEntry] of Object.entries(snapshot.deletedEntries)) {
    stats[threadID][uid] = mergeSingleStatEntry(oldEntry, stats[threadID][uid]);
    restoredCount++;
  }

  writeStats(stats, threadID);

  return api.sendMessage(
    `⏪ Đã hoàn tác hành động [${snapshot.actionLabel}]!\n📦 Khôi phục thành công dữ liệu tương tác của ${restoredCount} thành viên (đã cộng dồn các tin nhắn mới phát sinh).`,
    threadID,
    messageID
  );
}

function chunkLines(lines, maxChars = 3500) {
  const chunks = [];
  let current = "";

  for (const line of lines) {
    if ((current + line + "\n").length > maxChars) {
      chunks.push(current.trimEnd());
      current = "";
    }
    current += `${line}\n`;
  }

  if (current.trim()) chunks.push(current.trimEnd());
  return chunks;
}

async function sendMessageSafe(api, body, threadID, replyToMessageID) {
  try {
    const result = await api.sendMessage(body, threadID, replyToMessageID);
    if (result && typeof result === "object") return { ok: true, info: result };
    return { ok: true, info: null };
  } catch {
    try {
      await new Promise((r) => setTimeout(r, 700));
      const resultRetry = await api.sendMessage(
        body,
        threadID,
        replyToMessageID,
      );
      if (resultRetry && typeof resultRetry === "object")
        return { ok: true, info: resultRetry };
      return { ok: true, info: null };
    } catch (e2) {
      return { ok: false, error: e2 };
    }
  }
}

function buildRankList({ threadInfo, threadStats, threshold }) {
  const memberInfo = threadInfo.userInfo || [];
  const memberMap = new Map(memberInfo.map((u) => [String(u.id), u]));
  const participantIDs = Array.isArray(threadInfo.participantIDs)
    ? threadInfo.participantIDs.map((id) => String(id))
    : [];
  const participantSet = new Set(participantIDs);
  const { dayKey, weekKey, monthKey } = toDateKeys();

  const allIDs = new Set([
    ...Object.keys(threadStats || {}),
    ...participantSet,
  ]);

  const list = Array.from(allIDs).map((uid) => {
    const user = memberMap.get(uid);
    const name = user?.name || global.data?.userName?.get(String(uid)) || `User ${uid.slice(-6)}`;
    const normalized = normalizeStatEntry(threadStats?.[uid]);
    const count = Number(normalized.total || 0);
    const dayCount = Number(normalized.daily?.[dayKey] || 0);
    const weekCount = Number(normalized.weekly?.[weekKey] || 0);
    const monthCount = Number(normalized.monthly?.[monthKey] || 0);
    const inGroup = participantSet.has(uid);

    return { uid, name, count, dayCount, weekCount, monthCount, inGroup, streak: normalized.streak };
  });

  const filtered =
    typeof threshold === "number"
      ? list.filter((item) => item.count <= threshold)
      : list;

  return filtered.sort((a, b) => b.count - a.count);
}

function isFacebookDeadName(name = "") {
  const raw = String(name || "")
    .replace(/\u00A0/g, " ")
    .trim()
    .toLowerCase();

  const normalized = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!normalized) return false;
  return normalized === "nguoi dung facebook" || normalized === "facebook user";
}

function stripDiacritics(s = "") {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase();
}

function suppressLeaveEvents(threadID, durationMs = 15000) {
  global.leaveEventSuppressByThread = global.leaveEventSuppressByThread || {};
  global.leaveEventSuppressByThread[String(threadID)] = Date.now() + durationMs;
}

async function sendWarning({ api, threadID, ranked, botID, metricKey = "count", threshold = 0 }) {
  const limit = Number(threshold);
  const metricLabels = {
    count: "tổng tin nhắn",
    dayCount: "tin nhắn hôm nay",
    weekCount: "tin nhắn tuần này",
    monthCount: "tin nhắn tháng này",
  };
  const metricLabel = metricLabels[metricKey] || metricLabels.count;

  const candidates = ranked.filter((item) => {
    const uid = String(item.uid);
    if (!item.inGroup) return false;
    if (uid === botID) return false;
    return Number(item[metricKey] || 0) <= limit;
  });

  if (candidates.length === 0) {
    return api.sendMessage(
      `📭 Không có thành viên nào có ${metricLabel} ≤ ${limit}.`,
      threadID
    );
  }

  let body = `📣 CẢNH BÁO TƯƠNG TÁC\nCác thành viên sau đây có ${metricLabel} ≤ ${limit}:\n━━━━━━━━━━━━━\n`;
  const mentions = [];

  candidates.forEach((item, index) => {
    const cleanName = String(item.name || "").replace(/[\r\n]+/g, " ").trim() || `User ${String(item.uid).slice(-6)}`;
    const mentionText = `@${cleanName}`;
    const prefixOfLine = `${index + 1}. `;
    const fromIndex = body.length + prefixOfLine.length;

    body += `${prefixOfLine}${mentionText} — ${Number(item[metricKey] || 0)} tin\n`;

    mentions.push({
      id: String(item.uid),
      tag: mentionText,
      fromIndex: fromIndex
    });
  });

  body += `\n👉 Vui lòng tương tác tích cực hơn để tránh bị lọc khỏi nhóm!`;

  await sendMessageSafe(api, { body, mentions }, threadID);
}

module.exports = {
  name: "checktt",
  description: "Kiểm tra tương tác, lọc/kick/reset dữ liệu tin nhắn",
  usage:
    `\n${prefix}checktt all → Xem top tương tác tất cả thành viên\n${prefix}checktt → Xem top tương tác của 1 người\n${prefix}checktt ngày → Top tương tác hôm nay\n${prefix}checktt tuần → Top tuần này\n${prefix}checktt tháng → Top tháng này\n${prefix}checktt toplv → Xem bảng xếp hạng level trong nhóm\n${prefix}checktt locmem [X] → Lọc thành viên từ X tin nhắn trở xuống\n${prefix}checktt kickdead → Kick thành viên bị bay acc\n${prefix}checktt clear → Làm sạch dữ liệu tương tác\n${prefix}checktt canhbao [X] → Cảnh báo theo tổng tin nhắn ≤ X (mặc định 0)\n${prefix}checktt canhbao [ngày|tuần|tháng] [X] → Cảnh báo theo mốc thời gian, X mặc định 0\n${prefix}checktt reset → Reset dữ liệu nhóm (Admin)\n${prefix}checktt undo → Hoàn tác lệnh xóa dữ liệu gần nhất trong 24h\n━━━━━━━━━━━━━\n📊 Thống kê tự động theo ngày/tuần/tháng`,

  execute: async ({ api: originalApi, event, args }) => {
    const api = Object.create(originalApi);
    api.sendMessage = (...args) => {
      let msg = args[0];
      let text = typeof msg === "string" ? msg : (msg && msg.body) || "";
      if (text.startsWith("📊") && typeof api.sendMessageEffect === "function") {
        const effects = ["LOVE", "GIFTWRAP", "CELEBRATION", "FIRE"];
        const randomEffect = effects[Math.floor(Math.random() * effects.length)];
        if (typeof msg === "string") {
          msg = { body: msg, effect: randomEffect };
        } else if (msg && typeof msg === "object") {
          if (!msg.effect) {
            msg.effect = randomEffect;
          }
        }
        args[0] = msg;
        return api.sendMessageEffect(...args);
      }
      return originalApi.sendMessage(...args);
    };

    const { threadID, messageID, senderID } = event;

    const cooldown = checkCooldown({
      command: "checktt",
      key: senderID,
      durationMs: 10000,
    });
    if (!cooldown.allowed) {
      return api.sendMessage(
        `⏳ Vui lòng chờ ${cooldown.timeLeft}s trước khi dùng lại lệnh này.`,
        threadID,
        messageID,
      );
    }

    try {
      let threadInfo;
      try {
        threadInfo = await getThreadInfoCached(api, threadID);
      } catch (err) {
        console.error("Error getting thread info:", err);
        return api.sendMessage(
          "⚠️ Không thể lấy thông tin nhóm. Vui lòng thử lại sau.",
          threadID,
          messageID,
        );
      }

      if (!threadInfo || !threadInfo.isGroup) {
        return api.sendMessage(
          "⚠️ Lệnh này chỉ dùng trong nhóm.",
          threadID,
          messageID,
        );
      }

      const adminIDs = toAdminIdList(threadInfo);
      const botID = String(api.getCurrentUserID());
      const isSenderAdmin = adminIDs.includes(String(senderID));

      // Get admin bot UIDs safely
      let adminBotUIDs = [];
      try {
        const config = getBotConfig();
        adminBotUIDs = config?.adminIDs || [];
      } catch (error) {
        console.error("Error getting admin bot UIDs:", error);
        adminBotUIDs = [];
      }

      // Check renter status for management actions
      let isRenter = false;
      try {
        const { getRenterID } = require("../../utils/rental");
        const renterID = await getRenterID(threadID);
        isRenter = renterID && String(senderID) === String(renterID);
      } catch (e) {}

      const isSenderBotAdmin = Array.isArray(adminBotUIDs)
        ? adminBotUIDs.includes(String(senderID))
        : false;
      const isBotAdmin = adminIDs.includes(botID);
      const canManageChecktt = isSenderAdmin || isSenderBotAdmin || isRenter;

      const stats = readStats(threadID);
      if (!stats[threadID]) stats[threadID] = {};
      const threadStats = stats[threadID];
      const rankedBase = buildRankList({ threadInfo, threadStats });

      const sub = (args[0] || "").toLowerCase();
      const subNorm = stripDiacritics(sub);

      if (subNorm === "canhbao" || subNorm === "cb") {
        if (!canManageChecktt) {
          return api.sendMessage(
            "⚠️ Chỉ QTV nhóm, người thuê bot hoặc chủ bot mới được sử dụng tính năng cảnh báo.",
            threadID,
            messageID,
          );
        }

        const warningPeriods = {
          ngay: "dayCount",
          tuan: "weekCount",
          thang: "monthCount",
        };
        const requestedPeriod = stripDiacritics(String(args[1] ?? "").trim());
        const metricKey = warningPeriods[requestedPeriod] || "count";
        const rawThreshold = String(
          warningPeriods[requestedPeriod] ? args[2] ?? "" : args[1] ?? "",
        ).trim();
        const threshold = rawThreshold === "" ? 0 : Number(rawThreshold);
        if (!Number.isInteger(threshold) || threshold < 0) {
          return api.sendMessage(
            `⚠️ Dùng: ${prefix}checktt canhbao [X] hoặc ${prefix}checktt canhbao [ngày|tuần|tháng] [X], với X là số nguyên ≥ 0.`,
            threadID,
            messageID,
          );
        }

        await sendWarning({
          api,
          threadID,
          ranked: rankedBase,
          botID,
          metricKey,
          threshold,
        });
        return;
      }

      if (subNorm === "undo" || subNorm === "hoantac" || subNorm === "restore") {
        if (!canManageChecktt) {
          return api.sendMessage(
            "⚠️ Chỉ QTV nhóm, người thuê bot hoặc chủ bot mới được hoàn tác dữ liệu tương tác.",
            threadID,
            messageID,
          );
        }
        return handleUndoAction({ api, threadID, messageID });
      }

      if (sub === "reset") {
        if (!canManageChecktt) {
          return api.sendMessage(
            "⚠️ Chỉ QTV nhóm, người thuê bot hoặc chủ bot mới được reset dữ liệu tương tác.",
            threadID,
            messageID,
          );
        }

        const existingKeys = Object.keys(threadStats || {});
        if (existingKeys.length === 0) {
          return api.sendMessage(
            "📭 Dữ liệu tương tác của nhóm hiện đang trống.",
            threadID,
            messageID,
          );
        }

        saveThreadUndoSnapshot(global.currentClusterId || 1, threadID, {
          action: "reset",
          actionLabel: "reset toàn bộ dữ liệu nhóm",
          actorID: senderID,
          deletedEntries: threadStats,
        });

        stats[threadID] = {};
        writeStats(stats, threadID);
        const sent = await sendMessageSafe(
          api,
          `✅ Đã reset dữ liệu tin nhắn của nhóm này (${existingKeys.length} thành viên).\n💡 Lỡ tay? Gõ ${prefix}checktt undo hoặc reply "undo" vào tin nhắn này trong 24h để khôi phục.`,
          threadID,
          messageID,
        );
        registerUndoReplyContext(sent.info, threadID, senderID);
        return;
      }

      if (sub === "clear") {
        if (!canManageChecktt) {
          return api.sendMessage(
            "⚠️ Chỉ QTV nhóm, người thuê bot hoặc chủ bot mới được clear dữ liệu tương tác.",
            threadID,
            messageID,
          );
        }

        const participantSet = new Set(
          Array.isArray(threadInfo.participantIDs)
            ? threadInfo.participantIDs.map((id) => String(id))
            : [],
        );
        const allStatIDs = Object.keys(threadStats || {});
        const removedIDs = allStatIDs.filter(
          (uid) => !participantSet.has(String(uid)),
        );

        if (removedIDs.length === 0) {
          return api.sendMessage(
            "📭 Không có thành viên đã rời nhóm trong danh sách để xóa.",
            threadID,
            messageID,
          );
        }

        const deletedEntries = {};
        for (const uid of removedIDs) {
          if (stats[threadID][uid] !== undefined) {
            deletedEntries[uid] = stats[threadID][uid];
            delete stats[threadID][uid];
          }
        }

        saveThreadUndoSnapshot(global.currentClusterId || 1, threadID, {
          action: "clear",
          actionLabel: `clear ${removedIDs.length} thành viên rời nhóm`,
          actorID: senderID,
          deletedEntries,
        });

        writeStats(stats, threadID);
        const sent = await sendMessageSafe(
          api,
          `🧹 Đã clear ${removedIDs.length} thành viên đã rời nhóm khỏi dữ liệu tương tác.\n💡 Lỡ tay? Gõ ${prefix}checktt undo hoặc reply "undo" vào tin nhắn này trong 24h để khôi phục.`,
          threadID,
          messageID,
        );
        registerUndoReplyContext(sent.info, threadID, senderID);
        return;
      }

      if (sub === "kickdead") {
        if (!canManageChecktt) {
          return api.sendMessage(
            "⚠️ Chỉ QTV nhóm, người thuê bot hoặc chủ bot mới được kickdead.",
            threadID,
            messageID,
          );
        }
        if (!isBotAdmin) {
          return api.sendMessage(
            "❌ Bot cần quyền QTV để kick thành viên.",
            threadID,
            messageID,
          );
        }

        const candidates = rankedBase.filter((item) => {
          const uid = String(item.uid);
          if (!item.inGroup) return false;
          if (uid === botID) return false;
          return isFacebookDeadName(item.name);
        });

        if (candidates.length === 0) {
          return api.sendMessage(
            "📭 Không có tài khoản 'Người dùng Facebook' nào trong danh sách tương tác.",
            threadID,
            messageID,
          );
        }

        let success = 0;
        let failed = 0;
        const failedDetails = [];

        if (
          !(
            api.removeUserFromGroup ||
            api.removeParticipant ||
            api.removeUser ||
            api.removeUserFromThread ||
            api.removeParticipantFromThread ||
            api.gcmember
          )
        ) {
          return api.sendMessage(
            "❌ Bot hiện tại không hỗ trợ chức năng kick do thư viện thiếu API xóa participant. Vui lòng cập nhật thư viện/phiên bản.",
            threadID,
            messageID,
          );
        }

        const removeUser = async (uid, tid) => {
          if (api.removeUserFromGroup) return api.removeUserFromGroup(uid, tid);
          if (api.removeParticipant) return api.removeParticipant(uid, tid);
          if (api.gcmember) return api.gcmember("remove", uid, tid);
          if (api.removeUser) return api.removeUser(uid, tid);
          if (api.removeUserFromThread)
            return api.removeUserFromThread(uid, tid);
          if (api.removeParticipantFromThread)
            return api.removeParticipantFromThread(uid, tid);
          throw new Error("Library missing remove function");
        };

        for (const user of candidates) {
          const uid = String(user.uid);
          try {
            await removeUser(uid, threadID);
            success++;
            await new Promise((r) => setTimeout(r, 300));
          } catch (e) {
            failed++;
            failedDetails.push(
              `- ${user.name || uid} (${uid}): ${e?.message || "kick lỗi"}`,
            );
          }
        }

        const failed_txt = failed > 0 ? ` | ❌${failed}` : "";
        return api.sendMessage(
          `✅ kickdead: ${success}/${candidates.length}${failed_txt}`,
          threadID,
          messageID,
        );
      }

      if (sub === "locmem") {
        const a1 = String(args[1] || "").trim();
        const a2 = String(args[2] || "").trim();

        let period = null;
        let threshold = NaN;

        const n1 = Number(a1);
        const n2 = Number(a2);

        if (!isNaN(n1) && a1 !== "") {
          threshold = n1;
          period = null;
        } else if (!isNaN(n2) && a2 !== "") {
          threshold = n2;
          period = stripDiacritics(a1 || "");
        }

        if (isNaN(threshold) || threshold < 0) {
          return api.sendMessage(
            "⚠️ Dùng đúng cú pháp: checktt locmem <số> hoặc checktt locmem [ngày|tuần|tháng] <số>",
            threadID,
            messageID,
          );
        }

        if (!isBotAdmin) {
          return api.sendMessage(
            "❌ Bot cần quyền QTV để xóa thành viên bằng locmem.",
            threadID,
            messageID,
          );
        }

        const periodMap = {
          ngay: "dayCount",
          tuan: "weekCount",
          thang: "monthCount",
        };

        const metricKey = period && periodMap[period] ? periodMap[period] : null;

        const candidates = rankedBase.filter((item) => {
          const uid = String(item.uid);
          if (!item.inGroup) return false;
          if (adminIDs.includes(uid)) return false;
          if (uid === botID) return false;
          const val = metricKey ? Number(item[metricKey] || 0) : Number(item.count || 0);
          return val <= threshold;
        });

        if (candidates.length === 0) {
          const when = metricKey ? (period === 'ngay' ? 'hôm nay' : period === 'tuan' ? 'tuần này' : 'tháng này') : 'tổng';
          return api.sendMessage(
            `📭 Không có thành viên nào có ${when} <= ${threshold}.`,
            threadID,
            messageID,
          );
        }

        suppressLeaveEvents(
          threadID,
          Math.max(15000, candidates.length * 1200),
        );

        let success = 0;
        let failed = 0;
        const failedDetails = [];

        if (
          !(
            api.removeUserFromGroup ||
            api.removeParticipant ||
            api.removeUser ||
            api.removeUserFromThread ||
            api.removeParticipantFromThread ||
            api.gcmember
          )
        ) {
          return api.sendMessage(
            "❌ Bot hiện tại không hỗ trợ chức năng kick do thư viện thiếu API xóa participant. Vui lòng cập nhật thư viện/phiên bản.",
            threadID,
            messageID,
          );
        }

        const removeUser = async (uid, tid) => {
          if (api.removeUserFromGroup) return api.removeUserFromGroup(uid, tid);
          if (api.removeParticipant) return api.removeParticipant(uid, tid);
          if (api.gcmember) return api.gcmember("remove", uid, tid);
          if (api.removeUser) return api.removeUser(uid, tid);
          if (api.removeUserFromThread)
            return api.removeUserFromThread(uid, tid);
          if (api.removeParticipantFromThread)
            return api.removeParticipantFromThread(uid, tid);
          throw new Error("Library missing remove function");
        };

        const deletedEntries = {};
        for (const user of candidates) {
          const uid = String(user.uid);
          try {
            await removeUser(uid, threadID);

            if (stats[threadID] && stats[threadID][uid] !== undefined) {
              deletedEntries[uid] = stats[threadID][uid];
              delete stats[threadID][uid];
            }

            success++;
            await new Promise((r) => setTimeout(r, 300));
          } catch (e) {
            failed++;
            failedDetails.push(
              `- ${user.name || uid} (${uid}): ${e?.message || "xóa lỗi"}`,
            );
          }
        }

        const hasUndo = saveThreadUndoSnapshot(global.currentClusterId || 1, threadID, {
          action: "locmem",
          actionLabel: `locmem xóa data ${Object.keys(deletedEntries).length} thành viên`,
          actorID: senderID,
          deletedEntries,
        });

        writeStats(stats, threadID);

        const failed_txt = failed > 0 ? ` | ❌${failed}` : "";
        const label = metricKey ? (period === 'ngay' ? 'hôm nay' : period === 'tuan' ? 'tuần' : 'tháng') : 'tổng';
        const undoHint = hasUndo ? `\n💡 Gõ ${prefix}checktt undo hoặc reply "undo" để khôi phục dữ liệu tin nhắn.` : "";
        const sent = await sendMessageSafe(
          api,
          `✅ locmem (${label} <= ${threshold}): ${success}/${candidates.length}${failed_txt}${undoHint}`,
          threadID,
          messageID,
        );
        if (hasUndo) registerUndoReplyContext(sent.info, threadID, senderID);
        return;
      }

      const metricBySub = {
        ngay: {
          metricKey: "dayCount",
          label: "NGÀY",
          metricText: "tin hôm nay",
        },
        tuan: {
          metricKey: "weekCount",
          label: "TUẦN",
          metricText: "tin tuần này",
        },
        thang: {
          metricKey: "monthCount",
          label: "THÁNG",
          metricText: "tin tháng này",
          getTitle: () => {
            const { monthKey } = toDateKeys();
            return `📊 TOP THÁNG ${formatMonthLabel(monthKey)}`;
          },
        },
      };

      if (metricBySub[subNorm]) {
        const config = metricBySub[subNorm];
        const ranked = [...rankedBase].sort((a, b) => {
          const metricDiff =
            Number(b[config.metricKey] || 0) - Number(a[config.metricKey] || 0);
          if (metricDiff !== 0) return metricDiff;
          return Number(b.count || 0) - Number(a.count || 0);
        });

        if (ranked.length === 0) {
          return api.sendMessage(
            "📭 Chưa có dữ liệu thành viên để hiển thị.",
            threadID,
            messageID,
          );
        }

        const totalPeriodMessages = ranked.reduce((acc, item) => acc + Number(item[config.metricKey] || 0), 0);

        const title = config.getTitle
          ? config.getTitle()
          : `📊 TOP ${config.label}`;
        const lines = [
          `${title}`,
          "━━━━━━━━━━━━━",
          ...ranked.map((item, idx) => {
            const status = item.inGroup ? "" : " (❌)";
            const count = Number(item[config.metricKey] || 0);
            const streak = item.streak?.current || 0;
            return `${idx + 1}. ${item.name}${status} - ${count} tin | ${streak} ngày 🔥`;
          }),
          "━━━━━━━━━━━━━",
          `💬 Tổng tin nhắn ${config.label.toLowerCase()}: ${totalPeriodMessages}`,
          "",
          "(Reply STT để kick/xóa data)",
          `Gõ ${prefix}help checktt để xem hướng dẫn chi tiết`
        ];

        const chunks = chunkLines(lines);

        global.checkttReplyContexts = global.checkttReplyContexts || {};

        const sentMessageIDs = [];
        for (let i = 0; i < chunks.length; i++) {
          const sent = await sendMessageSafe(
            api,
            chunks[i],
            threadID,
            i === chunks.length - 1 ? messageID : undefined,
          );

          if (!sent.ok) {
            return api.sendMessage(
              "❌ Facebook đang lỗi tạm thời, thử lại sau vài giây.",
              threadID,
              messageID,
            );
          }

          if (sent.info?.messageID) {
            sentMessageIDs.push(sent.info.messageID);
          }
        }

        if (sentMessageIDs.length > 0) {
          const replyContext = {
            author: String(senderID),
            threadID: String(threadID),
            ranked,
            metricKey: config.metricKey,
            createdAt: Date.now(),
          };

          for (const mid of sentMessageIDs) {
            global.checkttReplyContexts[mid] = replyContext;
          }
        }

        return;
      }

      if (!sub || (event.mentions && Object.keys(event.mentions).length > 0)) {
        let targetID = String(senderID);
        if (event.messageReply) {
          targetID = String(event.messageReply.senderID);
        } else if (event.mentions && Object.keys(event.mentions).length > 0) {
          targetID = String(Object.keys(event.mentions)[0]);
        }

        const target = rankedBase.find((item) => String(item.uid) === targetID);

        const sortedByMetric = (metricKey) => {
          return [...rankedBase].sort((a, b) => {
            const metricDiff =
              Number(b[metricKey] || 0) - Number(a[metricKey] || 0);
            if (metricDiff !== 0) return metricDiff;
            return Number(b.count || 0) - Number(a.count || 0);
          });
        };

        const getRank = (sortedList, uid) => {
          const idx = sortedList.findIndex(
            (item) => String(item.uid) === String(uid),
          );
          return idx >= 0 ? idx + 1 : sortedList.length;
        };

        const mentionName = event.mentions && event.mentions[targetID] ? String(event.mentions[targetID]).replace(/^@/, '') : `User ${targetID.slice(-6)}`;
        const safeTarget = target || {
          uid: targetID,
          name: mentionName,
          count: 0,
          dayCount: 0,
          weekCount: 0,
          monthCount: 0,
          inGroup: false,
          streak: { current: 0, lastDate: null, lastTime: 0, longest: 0, brokenCount: 0 }
        };

        const LevelSystem = require("../../utils/LevelSystem");
        const userLevel = await LevelSystem.getLevel(safeTarget.uid, threadID);
        const userExp = await LevelSystem.getExp(safeTarget.uid, threadID);
        const reqExp = LevelSystem.getRequiredExp(userLevel);

        const dayRank = getRank(sortedByMetric("dayCount"), safeTarget.uid);
        const weekRank = getRank(sortedByMetric("weekCount"), safeTarget.uid);
        const monthRank = getRank(sortedByMetric("monthCount"), safeTarget.uid);
        const totalRank = getRank(sortedByMetric("count"), safeTarget.uid);

        let msg = `📊 THÔNG TIN TƯƠNG TÁC: ${safeTarget.name}\n`;
        msg += `━━━━━━━━━━━━━\n`;
        msg += `• Hạng ngày: #${dayRank}/${rankedBase.length} (${safeTarget.dayCount} tin)\n`;
        msg += `• Hạng tuần: #${weekRank}/${rankedBase.length} (${safeTarget.weekCount} tin)\n`;
        msg += `• Hạng tháng: #${monthRank}/${rankedBase.length} (${safeTarget.monthCount} tin)\n`;
        msg += `• Hạng tổng: #${totalRank}/${rankedBase.length} (${safeTarget.count} tin)\n`;
        msg += `━━━━━━━━━━━━━\n`;
        const formatNum = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
        const titleInfo = LevelSystem.getTitle(userLevel);

        msg += `⭐ Cấp: ${userLevel}\n`;
        msg += `🏷️ Danh hiệu: ${titleInfo.icon} ${titleInfo.title}\n`;
        msg += `EXP: ${formatNum(userExp)} / ${formatNum(reqExp)}\n`;
        msg += `━━━━━━━━━━━━━\n`;
        msg += `🔥 Chuỗi tương tác: ${safeTarget.streak?.current || 0} ngày liên tục\n`;
        msg += `🏆 Kỷ lục chuỗi: ${safeTarget.streak?.longest || 0} ngày\n`;

        const lastTimeFormatted = formatDateTime(safeTarget.streak?.lastTime);
        msg += `⏰ Tương tác gần nhất: ${lastTimeFormatted}`;

        return api.sendMessage(msg, threadID, messageID);
      }

      if (subNorm === "toplv" || subNorm === "level") {
        const LevelSystem = require("../../utils/LevelSystem");
        const { getConnection } = require("../../utils/database");
        const connection = await getConnection();
        let dbRows = [];
        try {
          const [rows] = await connection.execute(
            "SELECT psid, level, current_exp, total_exp FROM messenger_users WHERE thread_id = ?",
            [String(threadID)]
          );
          dbRows = rows || [];
        } finally {
          connection.release();
        }

        const dbMap = new Map(dbRows.map(row => [String(row.psid), row]));
        const levelRanked = rankedBase.map(member => {
          const dbRow = dbMap.get(String(member.uid)) || { level: 0, current_exp: 0, total_exp: 0 };
          return {
            uid: member.uid,
            name: member.name,
            inGroup: member.inGroup,
            level: dbRow.level !== undefined && dbRow.level !== null ? Number(dbRow.level) : 0,
            currentExp: Number(dbRow.current_exp) || 0,
            totalExp: Number(dbRow.total_exp) || 0
          };
        }).sort((a, b) => {
          if (b.level !== a.level) return b.level - a.level;
          return b.totalExp - a.totalExp;
        });

        if (levelRanked.length === 0) {
          return api.sendMessage("📭 Chưa có dữ liệu cấp độ để hiển thị.", threadID, messageID);
        }

        const formatNum = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
        const lines = [
          "🏆 BẢNG XẾP HẠNG LEVEL NHÓM 🏆",
          "━━━━━━━━━━━━━",
          ...levelRanked.map((item, idx) => {
            const status = item.inGroup ? "" : " (❌)";
            const titleInfo = LevelSystem.getTitle(item.level);
            return `${idx + 1}. ${item.name}${status} - Cấp ${item.level} [${titleInfo.icon} ${titleInfo.title}]`;
          }),
          "━━━━━━━━━━━━━",
          "👉 Hãy tích cực trò chuyện để nâng cao thứ hạng của bạn!"
        ];

        const chunks = chunkLines(lines);
        for (let i = 0; i < chunks.length; i++) {
          await sendMessageSafe(
            api,
            chunks[i],
            threadID,
            i === chunks.length - 1 ? messageID : undefined,
          );
        }
        return;
      }

      if (sub !== "all") {
        return api.sendMessage(
          "⚠️ Cú pháp không hợp lệ. Dùng: checktt | checktt all | checktt ngày | checktt tuần | checktt tháng | checktt toplv",
          threadID,
          messageID,
        );
      }

      const ranked = rankedBase;

      if (ranked.length === 0) {
        const emptyMsg = "📭 Chưa có dữ liệu thành viên để hiển thị.";
        return api.sendMessage(emptyMsg, threadID, messageID);
      }

      const title = "📊 TOP TỔNG TIN NHẮN";

      const lines = [
        `${title}`,
        "━━━━━━━━━━━━━",
        ...ranked.map((item, idx) => {
          const status = item.inGroup ? "" : " (❌)";
          const count = Number(item.count || 0);
          const streak = item.streak?.current || 0;
          return `${idx + 1}. ${item.name}${status} - ${count} tin | ${streak} ngày 🔥`;
        }),
        "",
        "(Reply STT để kick/xóa data)",
        `Gõ ${prefix}help checktt để xem hướng dẫn chi tiết`
      ];

      const chunks = chunkLines(lines);

      global.checkttReplyContexts = global.checkttReplyContexts || {};

      const sentMessageIDs = [];
      for (let i = 0; i < chunks.length; i++) {
        const sent = await sendMessageSafe(
          api,
          chunks[i],
          threadID,
          i === chunks.length - 1 ? messageID : undefined,
        );

        if (!sent.ok) {
          return api.sendMessage(
            "❌ Facebook đang lỗi tạm thời, thử lại sau vài giây.",
            threadID,
            messageID,
          );
        }

        if (sent.info?.messageID) {
          sentMessageIDs.push(sent.info.messageID);
        }
      }

      if (sentMessageIDs.length > 0) {
        const replyContext = {
          author: String(senderID),
          threadID: String(threadID),
          ranked,
          createdAt: Date.now(),
        };

        for (const mid of sentMessageIDs) {
          global.checkttReplyContexts[mid] = replyContext;
        }
      }
    } catch (e) {
      console.error("Lỗi checktt:", e);
      return api.sendMessage("❌ Lỗi khi xử lý checktt.", threadID, messageID);
    }
  },

  handleReply: async ({ api: originalApi, event }) => {
    const api = Object.create(originalApi);
    api.sendMessage = (...args) => {
      let msg = args[0];
      let text = typeof msg === "string" ? msg : (msg && msg.body) || "";
      if (text.startsWith("📊") && typeof api.sendMessageEffect === "function") {
        const effects = ["LOVE", "GIFTWRAP", "CELEBRATION", "FIRE"];
        const randomEffect = effects[Math.floor(Math.random() * effects.length)];
        if (typeof msg === "string") {
          msg = { body: msg, effect: randomEffect };
        } else if (msg && typeof msg === "object") {
          if (!msg.effect) {
            msg.effect = randomEffect;
          }
        }
        args[0] = msg;
        return api.sendMessageEffect(...args);
      }
      return originalApi.sendMessage(...args);
    };

    try {
      if (event.type !== "message_reply") return;

      const { threadID, senderID, messageID, messageReply, body } = event;
      const replyContexts = global.checkttReplyContexts || {};
      const context = replyContexts[messageReply?.messageID];
      if (!context) return;

      if (String(context.threadID) !== String(threadID)) return;

      const input = String(body || "").trim();
      const inputNorm = stripDiacritics(input).replace(/\s+/g, " ").trim();

      if (context.type === "undo_prompt") {
        if (
          inputNorm !== "undo" &&
          inputNorm !== "hoantac" &&
          inputNorm !== "hoan tac" &&
          inputNorm !== "restore"
        ) {
          return;
        }

        const threadInfo = await getThreadInfoCached(api, threadID);
        const adminIDs = toAdminIdList(threadInfo);
        const isSenderAdmin = adminIDs.includes(String(senderID));

        let adminBotUIDs = [];
        try {
          const config = getBotConfig();
          adminBotUIDs = config?.adminIDs || [];
        } catch {}
        const isSenderBotAdmin = Array.isArray(adminBotUIDs)
          ? adminBotUIDs.includes(String(senderID))
          : false;

        let isRenter = false;
        try {
          const { getRenterID } = require("../../utils/rental");
          const renterID = await getRenterID(threadID);
          isRenter = renterID && String(senderID) === String(renterID);
        } catch {}

        if (!isSenderAdmin && !isSenderBotAdmin && !isRenter) {
          return api.sendMessage(
            "⚠️ Chỉ QTV nhóm, người thuê bot hoặc chủ bot mới được hoàn tác dữ liệu tương tác.",
            threadID,
            messageID,
          );
        }

        delete replyContexts[messageReply.messageID];
        return handleUndoAction({ api, threadID, messageID });
      }

      if (String(context.author) !== String(senderID)) {
        return api.sendMessage(
          "⚠️ Chỉ người gọi checktt mới được reply STT.",
          threadID,
          messageID,
        );
      }

      const botID = String(api.getCurrentUserID());

      // allow replying with: locmem <threshold>
      try {
        const bodyNorm = stripDiacritics(input).trim().toLowerCase();

        if (bodyNorm === "canhbao" || bodyNorm === "cb" || bodyNorm === "checktt canhbao" || bodyNorm === `${prefix}checktt canhbao`) {
          await sendWarning({
            api,
            threadID,
            ranked: context.ranked,
            metricKey: context.metricKey,
            botID,
          });
          return;
        }

        const locm = bodyNorm.match(/^locmem(?:\s+(\d+))?$/i);
        if (locm && context.metricKey) {
          const threshold = Number(locm[1]);

          if (isNaN(threshold) || threshold < 0) {
            return api.sendMessage(
              "⚠️ Dùng đúng cú pháp: reply: locmem <số_tin_tổng> (ví dụ: locmem 5)",
              threadID,
              messageID,
            );
          }

          const threadInfo = await getThreadInfoCached(api, threadID);
          const adminIDs = toAdminIdList(threadInfo);
          const isSenderAdmin = adminIDs.includes(String(senderID));

          // Get admin bot UIDs safely
          let adminBotUIDs = [];
          try {
            const config = getBotConfig();
            adminBotUIDs = config?.adminIDs || [];
          } catch (error) {
            console.error("Error getting admin bot UIDs:", error);
            adminBotUIDs = [];
          }

          const isSenderBotAdmin = Array.isArray(adminBotUIDs)
            ? adminBotUIDs.includes(String(senderID))
            : false;

          if (!isSenderAdmin && !isSenderBotAdmin) {
            return api.sendMessage(
              "⚠️ Chỉ QTV nhóm hoặc chủ bot mới được dùng locmem.",
              threadID,
              messageID,
            );
          }

          if (!adminIDs.includes(botID)) {
            return api.sendMessage(
              "❌ Bot cần quyền QTV để xóa thành viên bằng locmem.",
              threadID,
              messageID,
            );
          }

          const stats = readStats(threadID);
          if (!stats[threadID]) stats[threadID] = {};

          const metricKey = context.metricKey;

          const candidates = context.ranked.filter((item) => {
            const uid = String(item.uid);
            if (!item.inGroup) return false;
            if (adminIDs.includes(uid)) return false;
            if (uid === botID) return false;
            return Number(item[metricKey] || 0) <= threshold;
          });

          if (candidates.length === 0) {
            return api.sendMessage(
              `📭 Không có thành viên nào có ${metricKey} <= ${threshold}.`,
              threadID,
              messageID,
            );
          }

          suppressLeaveEvents(
            threadID,
            Math.max(15000, candidates.length * 1200),
          );

          let success = 0;
          let failed = 0;
          const failedDetails = [];

          if (
            !(
              api.removeUserFromGroup ||
              api.removeParticipant ||
              api.removeUser ||
              api.removeUserFromThread ||
              api.removeParticipantFromThread ||
              api.gcmember
            )
          ) {
            return api.sendMessage(
              "❌ Bot hiện tại không hỗ trợ chức năng kick do thư viện thiếu API xóa participant. Vui lòng cập nhật thư viện/phiên bản.",
              threadID,
              messageID,
            );
          }

          const removeUser = async (uid, tid) => {
            if (api.removeUserFromGroup) return api.removeUserFromGroup(uid, tid);
            if (api.removeParticipant) return api.removeParticipant(uid, tid);
            if (api.gcmember) return api.gcmember("remove", uid, tid);
            if (api.removeUser) return api.removeUser(uid, tid);
            if (api.removeUserFromThread) return api.removeUserFromThread(uid, tid);
            if (api.removeParticipantFromThread)
              return api.removeParticipantFromThread(uid, tid);
            throw new Error("Library missing remove function");
          };

          const deletedEntries = {};
          for (const user of candidates) {
            const uid = String(user.uid);
            try {
              await removeUser(uid, threadID);

              if (stats[threadID] && stats[threadID][uid] !== undefined) {
                deletedEntries[uid] = stats[threadID][uid];
                delete stats[threadID][uid];
              }

              success++;
              await new Promise((r) => setTimeout(r, 300));
            } catch (e) {
              failed++;
              failedDetails.push(
                `- ${user.name || uid} (${uid}): ${e?.message || "xóa lỗi"}`,
              );
            }
          }

          const hasUndo = saveThreadUndoSnapshot(global.currentClusterId || 1, threadID, {
            action: "locmem_reply",
            actionLabel: `locmem xóa data ${Object.keys(deletedEntries).length} thành viên`,
            actorID: senderID,
            deletedEntries,
          });

          writeStats(stats, threadID);

          const failed_txt = failed > 0 ? ` | ❌${failed}` : "";
          const undoHint = hasUndo ? `\n💡 Gõ ${prefix}checktt undo hoặc reply "undo" để khôi phục dữ liệu tin nhắn.` : "";
          const sent = await sendMessageSafe(
            api,
            `✅ locmem (${metricKey}, <= ${threshold}): ${success}/${candidates.length}${failed_txt}${undoHint}`,
            threadID,
            messageID,
          );
          if (hasUndo) registerUndoReplyContext(sent.info, threadID, senderID);
          return;
        }
      } catch (err) {
        console.error("Error handling locmem reply:", err);
      }

      if (!/^[0-9\s,.-]+$/.test(input)) {
        return;
      }

      const sttMatches = input.match(/\d+/g) || [];
      const sttList = [
        ...new Set(sttMatches.map((n) => Number(n)).filter(Number.isInteger)),
      ];

      if (sttList.length === 0) {
        return api.sendMessage(
          "⚠️ STT không hợp lệ. Ví dụ: 1 2 3 hoặc 1,2,3",
          threadID,
          messageID,
        );
      }

      if (sttList.length > 5) {
        return api.sendMessage(
          "⚠️ Mỗi lần chỉ xử lý tối đa 5 STT.",
          threadID,
          messageID,
        );
      }

      if (sttList.some((stt) => stt < 1 || stt > context.ranked.length)) {
        return api.sendMessage(
          "⚠️ Có STT vượt ngoài danh sách.",
          threadID,
          messageID,
        );
      }

      const threadInfo = await getThreadInfoCached(api, threadID);
      const adminIDs = toAdminIdList(threadInfo);
      const isSenderAdmin = adminIDs.includes(String(senderID));

      // Get admin bot UIDs safely
      let adminBotUIDs = [];
      try {
        const config = getBotConfig();
        adminBotUIDs = config?.adminIDs || [];
      } catch (error) {
        console.error("Error getting admin bot UIDs:", error);
        adminBotUIDs = [];
      }

      const isSenderBotAdmin = Array.isArray(adminBotUIDs)
        ? adminBotUIDs.includes(String(senderID))
        : false;

      if (!isSenderAdmin && !isSenderBotAdmin) {
        return api.sendMessage(
          "⚠️ Chỉ QTV nhóm hoặc chủ bot mới được xử lý kick/xóa bằng STT.",
          threadID,
          messageID,
        );
      }

      const participantSet = new Set(
        Array.isArray(threadInfo.participantIDs)
          ? threadInfo.participantIDs.map((id) => String(id))
          : [],
      );

      const selectedTargets = sttList
        .map((stt) => context.ranked[stt - 1])
        .filter(Boolean);

      if (selectedTargets.length > 1) {
        suppressLeaveEvents(threadID, 15000);
      }

      const hasKickCandidate = selectedTargets.some((target) => {
        const uid = String(target.uid);
        return (
          participantSet.has(uid) && uid !== botID && !adminIDs.includes(uid)
        );
      });

      if (hasKickCandidate && !adminIDs.includes(botID)) {
        return api.sendMessage(
          "❌ Bot cần quyền QTV để kick thành viên.",
          threadID,
          messageID,
        );
      }

      const stats = readStats(threadID);
      if (!stats[threadID]) stats[threadID] = {};

      let kicked = 0;
      let dataDeleted = 0;
      let skipped = 0;
      let failed = 0;
      const failedDetails = [];

      if (
        !(
          api.removeUserFromGroup ||
          api.removeParticipant ||
          api.removeUser ||
          api.removeUserFromThread ||
          api.removeParticipantFromThread ||
          api.gcmember
        )
      ) {
        return api.sendMessage(
          "❌ Bot hiện tại không hỗ trợ chức năng kick do thư viện thiếu API xóa participant. Vui lòng cập nhật thư viện/phiên bản.",
          threadID,
          messageID,
        );
      }

      const removeUser = async (uid, tid) => {
        if (api.removeUserFromGroup) return api.removeUserFromGroup(uid, tid);
        if (api.removeParticipant) return api.removeParticipant(uid, tid);
        if (api.gcmember) return api.gcmember("remove", uid, tid);
        if (api.removeUser) return api.removeUser(uid, tid);
        if (api.removeUserFromThread) return api.removeUserFromThread(uid, tid);
        if (api.removeParticipantFromThread)
          return api.removeParticipantFromThread(uid, tid);
        throw new Error("Library missing remove function");
      };

      const deletedEntries = {};
      for (const target of selectedTargets) {
        const uid = String(target.uid);

        if (participantSet.has(uid)) {
          if (uid === botID || adminIDs.includes(uid)) {
            skipped++;
            continue;
          }

          try {
            await removeUser(uid, threadID);
            kicked++;
            await new Promise((r) => setTimeout(r, 300));
          } catch (e) {
            failed++;
            failedDetails.push(
              `- ${target.name || uid}: ${e?.message || "kick lỗi"}`,
            );
          }
          continue;
        }

        if (stats[threadID][uid] !== undefined) {
          deletedEntries[uid] = stats[threadID][uid];
          delete stats[threadID][uid];
          dataDeleted++;
        } else {
          skipped++;
        }
      }

      const hasUndo = saveThreadUndoSnapshot(global.currentClusterId || 1, threadID, {
        action: "reply_stt",
        actionLabel: `xóa data theo STT (${dataDeleted} thành viên)`,
        actorID: senderID,
        deletedEntries,
      });

      writeStats(stats, threadID);

      let msg = `✅ Xử lý xong ${selectedTargets.length} mục.`;
      msg += `\n• Kick thành công: ${kicked}`;
      msg += `\n• Xóa data: ${dataDeleted}`;
      msg += `\n• Bỏ qua: ${skipped}`;
      msg += `\n• Thất bại: ${failed}`;

      if (failedDetails.length > 0) {
        msg += `\n\n📌 Chi tiết lỗi:\n${failedDetails.slice(0, 10).join("\n")}`;
      }
      if (hasUndo) {
        msg += `\n\n💡 Lỡ tay xóa data? Gõ ${prefix}checktt undo hoặc reply "undo" vào tin nhắn này để khôi phục.`;
      }

      const sent = await sendMessageSafe(api, msg, threadID, messageID);
      if (hasUndo) registerUndoReplyContext(sent.info, threadID, senderID);
      return;
    } catch (e) {
      console.error("Lỗi checktt handleReply:", e);
    }
  },
};
