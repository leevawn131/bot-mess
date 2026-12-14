const path = require("path");
const { checkCooldown } = require(path.resolve(__dirname, "../../utils/cooldown"));
const { isAdminBot } = require(path.resolve(__dirname, "../../utils/checkPermission"));
const {
  FB_PAGE_URL,
  formatVNDate,
  formatVNDateTime,
  syncDragonCodes,
  getLatestDragonCodes,
  getLatestDragonServers,
  upsertDragonServer,
  deleteDragonServer
} = require(path.resolve(__dirname, "../../utils/dragonService"));

const SEPARATOR = "─────────────";
const ADMIN_SUBS = new Set(["sync", "refresh", "capnhat", "addsv", "delsv"]);

function formatSyncModeLabel(mode) {
  switch (mode) {
    case "fb_session":
    case "fb_http_post":
      return "Session FB Bot";
    case "fb_public":
      return "Public FB (Fallback)";
    default:
      return "Cache SQLite";
  }
}

function parseAddServerArgs(rawText) {
  const cleaned = String(rawText || "").trim();
  if (!cleaned) return null;

  let parts = [];
  if (cleaned.includes("|")) {
    parts = cleaned.split("|").map((s) => s.trim()).filter(Boolean);
  } else if (cleaned.includes(",")) {
    parts = cleaned.split(",").map((s) => s.trim()).filter(Boolean);
  }

  if (parts.length !== 3) return null;
  return {
    name: parts[0],
    region: parts[1],
    launchDate: parts[2]
  };
}

module.exports = {
  name: "dragon",
  aliases: ["dragontraveler"],
  category: "tools",
  description: "Tra cứu 10 Giftcode mới nhất và 5 Server mới nhất của game Dragon Traveler",
  usage: `\n!dragon code → Xem 10 giftcode gần nhất từ Fanpage Dragon Traveler\n!dragon sv [khu_vực] → Xem 5 server mới nhất (Tên server, Khu vực, Ngày ra mắt)\n!dragon sync → (Admin Bot) Đồng bộ lại giftcode từ Facebook (cooldown 10 phút)\n!dragon addsv <Tên>, <Khu vực>, <DD/MM/YYYY> → (Admin Bot) Cập nhật server mới\n!dragon delsv <Tên server> → (Admin Bot) Xóa server khỏi danh sách`,
  permission: 0,
  hasPermission: 0,
  cooldowns: 3,

  execute: async ({ api, event, args, config }) => {
    const { threadID, messageID, senderID } = event;
    const prefix = config?.prefix || "!";
    const sub = String(args[0] || "").trim().toLowerCase();

    if (ADMIN_SUBS.has(sub) && !isAdminBot(senderID, api)) {
      return api.sendMessage(
        "❌ Chỉ Admin Bot mới có quyền dùng nhánh quản trị của lệnh Dragon Traveler (sync / addsv / delsv).",
        threadID,
        messageID
      );
    }

    const cd = checkCooldown({ command: "dragon", key: senderID, durationMs: 3000 });
    if (!cd.allowed) {
      return api.sendMessage(
        `⏳ Vui lòng đợi ${cd.timeLeft}s trước khi dùng lại lệnh này.`,
        threadID,
        messageID
      );
    }

    // 1. NHÁNH CODE: Hiển thị 10 giftcode gần nhất từ https://www.facebook.com/dragontravelerofficial
    if (sub === "code" || sub === "codes" || sub === "giftcode" || sub === "gc") {
      try {
        const { codes, meta, syncInfo } = await getLatestDragonCodes(api, {
          limit: 10,
          autoSync: true
        });

        if (!codes || codes.length === 0) {
          const reasonLine = syncInfo?.reason ? `\n⚠️ Chi tiết: ${syncInfo.reason}` : "";
          return api.sendMessage(
            `🐉 DRAGON TRAVELER • GIFTCODE\n${SEPARATOR}\n❌ Hiện chưa lấy được danh sách giftcode từ Fanpage Dragon Traveler.${reasonLine}\n📡 Nguồn: ${FB_PAGE_URL}`,
            threadID,
            messageID
          );
        }

        const lines = [
          `🐉 DRAGON TRAVELER • ${codes.length} GIFTCODE GẦN NHẤT`,
          SEPARATOR
        ];

        codes.forEach((item, index) => {
          const dateLabel = formatVNDate(item.posted_at);
          lines.push(`${index + 1}. ${item.code} (${dateLabel})`);
          if (item.post_title) {
            lines.push(`   └ ${item.post_title}`);
          }
        });

        lines.push(SEPARATOR);
        lines.push(`📡 Nguồn: facebook.com/dragontravelerofficial`);
        lines.push(
          `🕒 Cập nhật: ${formatVNDateTime(meta?.last_sync_at)} (${formatSyncModeLabel(meta?.last_mode)})`
        );

        if (meta?.auth_backoff_until && Number(meta.auth_backoff_until) > Date.now()) {
          lines.push(
            `🛡️ Đang tạm nghỉ cào bằng session bot tới ${formatVNDateTime(meta.auth_backoff_until)} để bảo vệ tài khoản.`
          );
        }

        return api.sendMessage(lines.join("\n"), threadID, messageID);
      } catch (err) {
        console.error("❌ [Dragon Command] Lỗi xử lý !dragon code:", err);
        return api.sendMessage(
          `❌ Không thể tải danh sách Giftcode Dragon Traveler lúc này: ${err.message}`,
          threadID,
          messageID
        );
      }
    }

    // 2. NHÁNH SV: Hiển thị 5 server mới nhất (Tên server, Khu vực, Thời gian ra mắt)
    if (sub === "sv" || sub === "server" || sub === "servers") {
      try {
        const regionFilter = args.slice(1).join(" ").trim() || null;
        const servers = await getLatestDragonServers({ limit: 5, region: regionFilter });

        if (!servers || servers.length === 0) {
          if (regionFilter) {
            return api.sendMessage(
              `🐉 DRAGON TRAVELER • SERVER (${regionFilter})\n${SEPARATOR}\n❌ Chưa có dữ liệu server nào thuộc khu vực "${regionFilter}".\n💡 Dùng ${prefix}dragon sv để xem tất cả khu vực.`,
              threadID,
              messageID
            );
          }

          return api.sendMessage(
            [
              `🐉 DRAGON TRAVELER • 5 SERVER MỚI NHẤT`,
              SEPARATOR,
              `⚠️ Hiện chưa có dữ liệu server trong hệ thống.`,
              `📌 Hiện chưa có website/API công khai nào của Dragon Traveler công bố danh sách server kèm ngày mở.`,
              `💡 Admin Bot có thể cập nhật server thật bằng lệnh:`,
              `${prefix}dragon addsv Peridot, Asia, 15/11/2026`
            ].join("\n"),
            threadID,
            messageID
          );
        }

        const header = regionFilter
          ? `🐉 DRAGON TRAVELER • ${servers.length} SERVER MỚI NHẤT (${regionFilter.toUpperCase()})`
          : `🐉 DRAGON TRAVELER • ${servers.length} SERVER MỚI NHẤT`;

        const lines = [header, SEPARATOR];
        servers.forEach((sv, index) => {
          lines.push(`${index + 1}. ${sv.name}, ${sv.region}, ${sv.launch_date}`);
        });
        lines.push(SEPARATOR);
        lines.push(`📌 Định dạng: Tên server, Khu vực, Thời gian ra mắt`);

        return api.sendMessage(lines.join("\n"), threadID, messageID);
      } catch (err) {
        console.error("❌ [Dragon Command] Lỗi xử lý !dragon sv:", err);
        return api.sendMessage(
          `❌ Không thể tải danh sách server Dragon Traveler: ${err.message}`,
          threadID,
          messageID
        );
      }
    }

    // 3. ADMIN: Ép đồng bộ lại giftcode từ Facebook (có cooldown cứng 10 phút)
    if (sub === "sync" || sub === "refresh" || sub === "capnhat") {
      try {
        const res = await syncDragonCodes(api, { force: true });
        if (res.throttled) {
          const mins = Math.ceil(res.waitSeconds / 60);
          return api.sendMessage(
            `🛡️ Đang trong thời gian giãn cách an toàn cho tài khoản bot. Vui lòng thử đồng bộ lại sau khoảng ${mins} phút (${res.waitSeconds}s).`,
            threadID,
            messageID
          );
        }

        if (!res.success) {
          return api.sendMessage(
            `❌ Đồng bộ giftcode Dragon Traveler thất bại: ${res.reason || "Lỗi không xác định"}`,
            threadID,
            messageID
          );
        }

        const lines = [
          `✅ Đã đồng bộ Giftcode Dragon Traveler!`,
          SEPARATOR,
          `📦 Số bài đã quét: ${res.postCount || 0}`,
          `🎁 Code lưu/cập nhật: ${res.addedOrUpdated || 0}`,
          `🔐 Chế độ: ${formatSyncModeLabel(res.mode)}`,
          `🕒 Thời gian: ${formatVNDateTime(res.lastSyncAt)}`
        ];
        if (res.warning) {
          lines.push(`⚠️ Ghi chú: ${res.warning}`);
        }
        return api.sendMessage(lines.join("\n"), threadID, messageID);
      } catch (err) {
        console.error("❌ [Dragon Command] Lỗi !dragon sync:", err);
        return api.sendMessage(`❌ Lỗi khi đồng bộ: ${err.message}`, threadID, messageID);
      }
    }

    // 4. ADMIN: Thêm/cập nhật server thật
    if (sub === "addsv") {
      const rawPayload = args.slice(1).join(" ").trim();
      const parsed = parseAddServerArgs(rawPayload);
      if (!parsed) {
        return api.sendMessage(
          [
            `❌ Sai cú pháp thêm server!`,
            `👉 Dùng: ${prefix}dragon addsv <Tên server>, <Khu vực>, <DD/MM/YYYY>`,
            `💡 Ví dụ: ${prefix}dragon addsv Peridot, Asia, 15/11/2026`
          ].join("\n"),
          threadID,
          messageID
        );
      }

      const res = await upsertDragonServer({
        name: parsed.name,
        region: parsed.region,
        launchDate: parsed.launchDate,
        source: "admin"
      });

      if (!res.success) {
        return api.sendMessage(`❌ Không thể lưu server: ${res.reason}`, threadID, messageID);
      }

      return api.sendMessage(
        `✅ Đã lưu server Dragon Traveler:\n• ${res.server.name}, ${res.server.region}, ${res.server.launch_date}`,
        threadID,
        messageID
      );
    }

    // 5. ADMIN: Xóa server
    if (sub === "delsv") {
      const rawPayload = args.slice(1).join(" ").trim();
      if (!rawPayload) {
        return api.sendMessage(
          `❌ Vui lòng nhập tên server cần xóa.\n👉 Cú pháp: ${prefix}dragon delsv <Tên server>`,
          threadID,
          messageID
        );
      }

      let name = rawPayload;
      let region = null;
      if (rawPayload.includes("|") || rawPayload.includes(",")) {
        const sep = rawPayload.includes("|") ? "|" : ",";
        const parts = rawPayload.split(sep).map((s) => s.trim()).filter(Boolean);
        name = parts[0] || "";
        region = parts[1] || null;
      }

      const res = await deleteDragonServer(name, region);
      if (!res.success) {
        return api.sendMessage(`❌ Không tìm thấy server "${name}" để xóa.`, threadID, messageID);
      }

      return api.sendMessage(
        `✅ Đã xóa ${res.deleted} bản ghi server "${name}" khỏi hệ thống.`,
        threadID,
        messageID
      );
    }

    // Menu hướng dẫn mặc định
    return api.sendMessage(
      [
        `🐉 DRAGON TRAVELER • MENU LỆNH`,
        SEPARATOR,
        `• ${prefix}dragon code → Xem 10 giftcode gần nhất từ Fanpage chính thức`,
        `• ${prefix}dragon sv [khu_vực] → Xem 5 server mới nhất`,
        SEPARATOR,
        `🔧 Dành cho Admin Bot:`,
        `• ${prefix}dragon sync → Đồng bộ lại code từ Facebook`,
        `• ${prefix}dragon addsv <Tên>, <Khu vực>, <DD/MM/YYYY> → Thêm/cập nhật server`,
        `• ${prefix}dragon delsv <Tên server> → Xóa server`
      ].join("\n"),
      threadID,
      messageID
    );
  }
};
