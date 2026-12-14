const path = require("path");
const { checkCooldown } = require(path.resolve(__dirname, "../../utils/cooldown"));
const { isAdminBot } = require(path.resolve(__dirname, "../../utils/checkPermission"));
const {
  SEPARATOR,
  fetchPTGRoleName,
  addPTGAccount,
  delPTGAccount,
  getAccountsByUser,
  getActiveGiftcodes,
  autoRedeemCodeForUser,
  autoRedeemAllCodesForUser,
  addGiftcode,
  crawlAndSyncGiftcodes,
  getThreadSettings,
  updateThreadSettings
} = require("../../utils/ptgHelper");
const { startPTGScheduler } = require("../../utils/ptgScheduler");

// Khởi tạo scheduler chạy nền
startPTGScheduler();

module.exports = {
  name: "ptg",
  aliases: ["codeptg", "playtogether"],
  category: "tools",
  description: "Bộ công cụ hỗ trợ game Play Together: Quản lý ID tài khoản & Nhập Giftcode tự động",
  usage: `\n{prefix}ptg → Xem menu hướng dẫn\n{prefix}ptg list → Xem danh sách ID tài khoản PTG đã lưu\n{prefix}ptg add <id> → Lưu ID tài khoản PTG (tự động lấy tên nhân vật)\n{prefix}ptg del <id> → Xóa ID tài khoản đã lưu\n{prefix}ptg code [giftcode/all] → Tra cứu hoặc nhập giftcode cho các tài khoản\n{prefix}ptg addcode <code> [quà] → Thêm giftcode mới & thông báo đến các nhóm\n{prefix}ptg notify [on/off/test] → Bật/tắt/thử nghiệm nhận thông báo Giftcode mới cho nhóm\n{prefix}ptg sync → Tự động cào và đồng bộ Giftcode mới từ internet`,
  permission: 0,
  cooldowns: 2,

  execute: async ({ api, event, args, config }) => {
    const { threadID, messageID, senderID } = event;
    const prefix = config?.prefix || "!";

    // Đảm bảo client lưu api instance cho scheduler
    if (api && (!global.client || !global.client.api)) {
      if (!global.client) global.client = {};
      global.client.api = api;
    }

    const sub = String(args[0] || "").trim().toLowerCase();
    const ADMIN_ONLY_SUBS = new Set(["addcode", "delcode", "notify", "thongbao", "sync", "crawl", "cao"]);
    if (ADMIN_ONLY_SUBS.has(sub) && !isAdminBot(senderID, api)) {
      return api.sendMessage(
        "❌ Chỉ Admin Bot (permission: 2) mới có quyền sử dụng các lệnh quản trị Giftcode Play Together (addcode / notify / sync)!",
        threadID,
        messageID
      );
    }

    // Cooldown 2s
    const cd = checkCooldown({ command: "ptg", key: senderID, durationMs: 2000 });
    if (!cd.allowed) {
      return api.sendMessage(`⏳ Vui lòng đợi ${cd.timeLeft}s trước khi tiếp tục.`, threadID, messageID);
    }

    // 1. LỆNH LIST: Xem danh sách ID đã nhập cho nhóm hiện tại
    if (sub === "list") {
      const userAccounts = await getAccountsByUser(threadID, senderID);

      if (userAccounts.length === 0) {
        return api.sendMessage(
          `🎮 TÀI KHOẢN PLAY TOGETHER\n${SEPARATOR}\n❌ Bạn chưa lưu tài khoản Play Together nào trong nhóm này!\n💡 Dùng lệnh: ${prefix}ptg add <ID_Game> để thêm tài khoản cho nhóm.`,
          threadID,
          messageID
        );
      }

      let msg = `🎮 DANH SÁCH TÀI KHOẢN PLAY TOGETHER (NHÓM HIỆN TẠI)\n${SEPARATOR}\n📦 Đã liên kết: ${userAccounts.length} tài khoản trong nhóm\n${SEPARATOR}\n`;
      userAccounts.forEach((acc, index) => {
        const ptgName = acc.nickname ? `🎮 ${acc.nickname}` : `🎮 Chưa đặt tên`;
        msg += `${index + 1}. ${ptgName} (ID: ${acc.ptg_id})\n`;
      });
      msg += `${SEPARATOR}\n💡 Reply (phản hồi) số thứ tự (hoặc "del <số>") để xóa nhanh ID khỏi nhóm!`;

      return api.sendMessage(msg, threadID, (err, info) => {
        if (!err && info?.messageID) {
          if (!global.client) global.client = {};
          if (!global.client.handleReply) global.client.handleReply = [];
          global.client.handleReply.push({
            name: "ptg",
            messageID: info.messageID,
            author: senderID,
            threadID: threadID,
            type: "list_reply",
            accounts: userAccounts
          });
        }
      }, messageID);
    }

    // 2. LỆNH ADD: Thêm ID tài khoản cho nhóm hiện tại (Tự động tra cứu tên nhân vật qua API VNG)
    if (sub === "add") {
      const ptgId = args[1];
      if (!ptgId) {
        return api.sendMessage(
          `❌ Vui lòng nhập ID Play Together cần thêm!\n👉 Cú pháp: ${prefix}ptg add <ID_Game>\nVí dụ: ${prefix}ptg add RJHD-ZT9L-LMYY`,
          threadID,
          messageID
        );
      }

      let nickname = args.slice(2).join(" ").trim() || null;

      // Nếu user không nhập tên -> Tự động tra cứu tên nhân vật từ API VNG
      if (!nickname) {
        const lookup = await fetchPTGRoleName(ptgId);
        if (lookup.success && lookup.roleName) {
          nickname = lookup.roleName;
        }
      }

      const res = await addPTGAccount(threadID, senderID, ptgId, nickname, "vng");

      if (res.success) {
        const ptgNameLine = nickname ? `🎮 Tên Ingame: ${nickname}\n` : "";
        return api.sendMessage(
          `✅ Đã lưu thành công tài khoản Play Together cho nhóm này!\n${SEPARATOR}\n${ptgNameLine}🆔 ID Game: ${res.ptgId}\n${SEPARATOR}\n💡 Dùng ${prefix}ptg list để xem lại danh sách trong nhóm.`,
          threadID,
          messageID
        );
      } else {
        return api.sendMessage(`❌ Thêm ID thất bại: ${res.reason || "Lỗi không xác định"}`, threadID, messageID);
      }
    }

    // 3. LỆNH DEL: Xóa ID tài khoản khỏi nhóm hiện tại
    if (sub === "del" || sub === "delete" || sub === "remove") {
      const ptgId = args[1];
      if (!ptgId) {
        return api.sendMessage(
          `❌ Vui lòng nhập ID cần xóa!\n👉 Cú pháp: ${prefix}ptg del <ID_Tài_Khoản>`,
          threadID,
          messageID
        );
      }

      const res = await delPTGAccount(threadID, senderID, ptgId);
      if (res.success) {
        return api.sendMessage(`✅ Đã xóa thành công tài khoản ID "${ptgId}" khỏi nhóm này.`, threadID, messageID);
      } else {
        return api.sendMessage(`❌ Không tìm thấy tài khoản ID "${ptgId}" trong danh sách của nhóm này.`, threadID, messageID);
      }
    }

    // 4. LỆNH CODE / REDEEM: Tra cứu giftcode hoặc nhập giftcode
    if (sub === "code" || sub === "redeem" || sub === "giftcode") {
      const inputCode = args[1];

      // Nếu không nhập mã code -> Hiển thị danh sách giftcode còn hạn
      if (!inputCode) {
        const codes = await getActiveGiftcodes();
        if (codes.length === 0) {
          return api.sendMessage(
            `🎁 PLAY TOGETHER • GIFTCODE\n${SEPARATOR}\nHiện tại chưa có giftcode mới nào trong hệ thống.\n💡 Bạn có thể đóng góp mã mới bằng: ${prefix}ptg addcode <MÃ> [Phần thưởng]`,
            threadID,
            messageID
          );
        }

        let msg = `🎁 PLAY TOGETHER • GIFTCODE CÒN HẠN\n${SEPARATOR}\n`;
        codes.forEach((c, idx) => {
          const exp = c.expires_at ? ` (Hạn: ${c.expires_at})` : "";
          msg += `${idx + 1}. 🔑 ${c.code}\n   💎 ${c.description || "Quà tặng sự kiện"}${exp}\n   🔗 playtogether://coupon?code=${c.code}\n\n`;
        });
        msg += `${SEPARATOR}\n💡 Chạm trực tiếp vào link playtogether://... trên điện thoại để nhận quà ngay vào hòm thư!`;

        return api.sendMessage(msg.trim(), threadID, messageID);
      }

      // Nhập TẤT CẢ giftcode cho tài khoản trong nhóm
      if (inputCode.toLowerCase() === "all" || inputCode.toLowerCase() === "nhapall") {
        const userAccounts = await getAccountsByUser(threadID, senderID);
        if (userAccounts.length === 0) {
          return api.sendMessage(
            `❌ Bạn chưa lưu tài khoản Play Together nào trong nhóm này!\n💡 Dùng lệnh: ${prefix}ptg add <ID_Game> để thêm tài khoản trước.`,
            threadID,
            messageID
          );
        }

        api.sendMessage(`⏳ Đang tự động nhập tất cả Giftcode cho ${userAccounts.length} tài khoản trong nhóm của bạn...`, threadID);
        const res = await autoRedeemAllCodesForUser(threadID, senderID);
        let msg = `🎁 KẾT QUẢ NHẬP TẤT CẢ GIFTCODE (NHÓM HIỆN TẠI)\n${SEPARATOR}\n`;

        for (const item of res.summary || []) {
          const accName = item.account.nickname ? `🎮 ${item.account.nickname}` : `🆔 ID: ${item.account.ptg_id}`;
          msg += `${accName}:\n`;
          for (const cr of item.codeResults) {
            const icon = cr.success ? "✅" : cr.isClaimed ? "⚠️" : "❌";
            msg += `• [${cr.code}]: ${icon} ${cr.message}\n`;
          }
          msg += `${SEPARATOR}\n`;
        }
        msg += `💡 Kiểm tra Hộp Thư trong game Play Together để nhận quà!`;
        return api.sendMessage(msg.trim(), threadID, messageID);
      }

      // Nhập 1 giftcode cụ thể cho tài khoản trong nhóm
      const cleanCode = inputCode.trim().toUpperCase();
      const userAccounts = await getAccountsByUser(threadID, senderID);

      if (userAccounts.length === 0) {
        return api.sendMessage(
          `🎁 PLAY TOGETHER • GIFTCODE\n${SEPARATOR}\n🔑 Mã quà: ${cleanCode}\n⚠️ Bạn chưa lưu ID tài khoản nào trong nhóm này (${prefix}ptg add <ID>)\n${SEPARATOR}\n🔗 Mở nhận 1-chạm:\nplaytogether://coupon?code=${cleanCode}\n🌐 Web VNG:\nhttps://levelup.vnggames.com/`,
          threadID,
          messageID
        );
      }

      const redeemRes = await autoRedeemCodeForUser(threadID, senderID, cleanCode);
      let msg = `🎁 KẾT QUẢ NHẬP GIFTCODE\n${SEPARATOR}\n🔑 Mã quà: ${cleanCode}\n${SEPARATOR}\n`;
      for (const r of redeemRes.results) {
        const accName = r.account.nickname ? `🎮 ${r.account.nickname}` : `🆔 ID: ${r.account.ptg_id}`;
        const icon = r.success ? "✅" : r.isClaimed ? "⚠️" : "❌";
        msg += `${accName} (ID: ${r.account.ptg_id}):\n${icon} ${r.message}\n\n`;
      }
      msg += `${SEPARATOR}\n🔗 Hoặc nhận 1-chạm:\nplaytogether://coupon?code=${cleanCode}`;

      return api.sendMessage(msg.trim(), threadID, messageID);
    }

    // 5. LỆNH ADDCODE: Thêm giftcode mới vào kho bot & phát sóng thông báo đến các nhóm đã bật notify
    if (sub === "addcode") {
      const code = args[1];
      if (!code) {
        return api.sendMessage(
          `❌ Vui lòng nhập mã Giftcode cần thêm!\n👉 Cú pháp: ${prefix}ptg addcode <MÃ_CODE> [Phần_Thưởng]`,
          threadID,
          messageID
        );
      }

      const desc = args.slice(2).join(" ").trim() || "Quà tặng Play Together";
      const res = await addGiftcode(code, desc, `Player`, api);

      if (res.success) {
        return api.sendMessage(
          `✅ Đã thêm Giftcode mới vào hệ thống và phát sóng thông báo đến các nhóm đang bật notify!\n${SEPARATOR}\n🔑 Mã: ${res.code}\n💎 Phần thưởng: ${desc}\n💡 Các thành viên trong nhóm có thể nhập ngay bằng: ${prefix}ptg code ${res.code}`,
          threadID,
          messageID
        );
      } else if (res.isDuplicate) {
        return api.sendMessage(`⚠️ Mã code "${res.code}" đã có sẵn trong hệ thống từ trước.`, threadID, messageID);
      } else {
        return api.sendMessage(`❌ Thêm code thất bại: ${res.reason || "Lỗi không xác định"}`, threadID, messageID);
      }
    }

    // 6. LỆNH NOTIFY: Bật / tắt nhận thông báo khi có Giftcode mới
    if (sub === "notify" || sub === "thongbao") {
      const status = String(args[1] || "").toLowerCase();

      if (!status) {
        const cur = await getThreadSettings(threadID);
        const st = cur.notify_code ? "🟢 BẬT" : "🔴 TẮT";
        const notifyMsg = `🔔 CẤU HÌNH THÔNG BÁO PLAY TOGETHER\n${SEPARATOR}\n🎁 Nhận thông báo Giftcode mới: ${st}\n${SEPARATOR}\n👉 Cú pháp:\n• ${prefix}ptg notify on ➔ Bật nhận thông báo\n• ${prefix}ptg notify off ➔ Tắt thông báo\n• ${prefix}ptg notify test ➔ Thử gửi thông báo mẫu lên nhóm\n${SEPARATOR}\n💡 Khi có Giftcode mới được thêm hoặc phát hành, bot sẽ tự động gửi tin nhắn báo vào các nhóm đang BẬT.`;

        return api.sendMessage(notifyMsg, threadID, messageID);
      }

      // Thử nghiệm thông báo lên nhóm
      if (status === "test" || status === "thu" || status === "check") {
        const testMsg = `🎁 PLAY TOGETHER • THÔNG BÁO THỬ NGHIỆM\n${SEPARATOR}\n🔔 Tính năng thông báo Giftcode mới đang hoạt động bình thường trên nhóm này!\n${SEPARATOR}\n💡 Khi phát hiện hoặc có thành viên đóng góp Giftcode mới, bot sẽ tự động gửi tin nhắn kèm link 1-chạm vào đây.`;
        return api.sendMessage(testMsg, threadID, messageID);
      }

      const isEnable = status === "on" || status === "1" || status === "bat" || status === "bật";
      const isDisable = status === "off" || status === "0" || status === "tat" || status === "tắt";

      if (!isEnable && !isDisable) {
        return api.sendMessage(
          `❌ Trạng thái không hợp lệ! Vui lòng chọn "on", "off" hoặc "test".\nVí dụ: ${prefix}ptg notify on`,
          threadID,
          messageID
        );
      }

      await updateThreadSettings(threadID, { notify_code: isEnable ? 1 : 0 });
      const textStatus = isEnable ? "BẬT" : "TẮT";

      return api.sendMessage(
        `✅ Đã ${textStatus} nhận thông báo khi có Giftcode Play Together mới cho nhóm này!\n💡 ${isEnable ? "Nhóm sẽ tự động nhận được tin nhắn mỗi khi có Giftcode mới." : "Nhóm sẽ không nhận tin nhắn tự động khi có Giftcode mới nữa."}`,
        threadID,
        messageID
      );
    }

    // 7. LỆNH SYNC / CRAWL: Tự động cào mã mới từ internet
    if (sub === "sync" || sub === "crawl" || sub === "cao") {
      api.sendMessage("🔍 Đang tiến hành quét và cào Giftcode Play Together mới nhất từ internet...", threadID);
      const res = await crawlAndSyncGiftcodes(api);

      if (!res.success) {
        return api.sendMessage(`❌ Đồng bộ thất bại: ${res.reason || "Lỗi không xác định"}`, threadID, messageID);
      }

      let msg = `🎁 KẾT QUẢ ĐỒNG BỘ GIFTCODE TỰ ĐỘNG\n${SEPARATOR}\n`;
      msg += `🌐 Nguồn cào: CellphoneS Sforum\n`;
      msg += `📦 Tổng số mã tìm thấy trên web: ${res.totalScraped}\n`;

      if (res.addedCount > 0) {
        msg += `✨ Đã thêm mới vào hệ thống: ${res.addedCount} mã:\n`;
        res.newCodes.forEach((code, idx) => {
          msg += `   ${idx + 1}. 🔑 ${code}\n`;
        });
        if (res.broadcasted) {
          msg += `📢 Đã tự động phát sóng thông báo mã mới tới các nhóm chat!\n`;
        }
      } else {
        msg += `✅ Toàn bộ mã trên web đã có sẵn trong kho, không có mã mới phát hành thêm.\n`;
      }
      msg += `${SEPARATOR}\n💡 Dùng ${prefix}ptg code để xem danh sách mã quà còn hạn.`;

      return api.sendMessage(msg.trim(), threadID, messageID);
    }

    // MENU HƯỚNG DẪN MẶC ĐỊNH
    const isBotAdminUser = isAdminBot(senderID, api);
    let menuMsg = `🎮 HỖ TRỢ PLAY TOGETHER • GIFTCODE\n${SEPARATOR}\n1. ${prefix}ptg list → Danh sách ID tài khoản đã lưu\n2. ${prefix}ptg add <ID> → Thêm ID (tự lấy tên nhân vật)\n3. ${prefix}ptg del <ID> → Xóa ID tài khoản\n4. ${prefix}ptg code → Xem danh sách Giftcode còn hạn\n5. ${prefix}ptg code all → Tự động nhập tất cả Code vào game`;
    if (isBotAdminUser) {
      menuMsg += `\n6. ${prefix}ptg addcode <Mã> → [Admin] Thêm Giftcode & phát thông báo\n7. ${prefix}ptg notify on/off → [Admin] Bật/tắt nhận thông báo Giftcode\n8. ${prefix}ptg sync → [Admin] Quét và đồng bộ Giftcode mới`;
    }
    menuMsg += `\n${SEPARATOR}\n💡 Reply (phản hồi) số từ 1 đến 5${isBotAdminUser ? " (hoặc 8)" : ""} để thao tác nhanh!`;

    return api.sendMessage(menuMsg, threadID, (err, info) => {
      if (!err && info?.messageID) {
        if (!global.client) global.client = {};
        if (!global.client.handleReply) global.client.handleReply = [];
        global.client.handleReply.push({
          name: "ptg",
          messageID: info.messageID,
          author: senderID,
          type: "menu_reply"
        });
      }
    }, messageID);
  },

  // Xử lý reply
  handleReply: async ({ api, event, handleReply, config, Users }) => {
    const { threadID, messageID, senderID, body } = event;
    const prefix = config?.prefix || "!";
    const text = String(body || "").trim();

    // Bắt buộc phải có handleReply context của chính lệnh ptg
    if (!handleReply || handleReply.name !== "ptg") return;

    // 1. Xử lý Reply xóa nhanh ID từ lệnh !ptg list
    if (handleReply.type === "list_reply") {
      if (senderID !== handleReply.author) {
        return api.sendMessage("⚠️ Chỉ người xem danh sách mới có quyền thao tác xóa tài khoản này!", threadID, messageID);
      }

      const lower = text.toLowerCase();
      // Xóa tất cả nếu nhập "all" hoặc "del all" hoặc "xoa all"
      if (lower === "all" || lower === "del all" || lower === "xoa all" || lower === "xóa all") {
        const accs = handleReply.accounts || [];
        for (const acc of accs) {
          await delPTGAccount(threadID, senderID, acc.ptg_id);
        }
        return api.sendMessage(`✅ Đã xóa toàn bộ ${accs.length} tài khoản Play Together của bạn trong nhóm này thành công!`, threadID, messageID);
      }

      // Bóc tách các số thứ tự được gửi (hỗ trợ "1", "del 1", "xoa 1 2", "1, 2")
      const nums = text.match(/\d+/g);
      if (!nums || nums.length === 0) {
        return api.sendMessage(`❌ Vui lòng phản hồi số thứ tự tài khoản cần xóa (ví dụ: 1 hoặc del 1).`, threadID, messageID);
      }

      const accs = handleReply.accounts || [];
      const deletedList = [];

      for (const n of nums) {
        const idx = parseInt(n, 10) - 1;
        if (idx >= 0 && idx < accs.length) {
          const target = accs[idx];
          const res = await delPTGAccount(threadID, senderID, target.ptg_id);
          if (res.success) {
            const nameStr = target.nickname ? `🎮 ${target.nickname} (ID: ${target.ptg_id})` : `ID: ${target.ptg_id}`;
            deletedList.push(nameStr);
          }
        }
      }

      if (deletedList.length > 0) {
        return api.sendMessage(
          `✅ Đã xóa thành công tài khoản: ${deletedList.join(", ")} khỏi nhóm này!\n💡 Dùng ${prefix}ptg list để xem lại danh sách trong nhóm.`,
          threadID,
          messageID
        );
      } else {
        return api.sendMessage(`❌ Số thứ tự không hợp lệ trong danh sách!`, threadID, messageID);
      }
    }

    // 2. Xử lý Reply Menu chính
    if (handleReply.type === "menu_reply") {
      // Dọn dẹp context khỏi cache sau khi chọn
      if (global.client && Array.isArray(global.client.handleReply)) {
        const idx = global.client.handleReply.findIndex(h => String(h.messageID) === String(handleReply.messageID));
        if (idx > -1) global.client.handleReply.splice(idx, 1);
      }

      const choice = text;
      if (choice === "1") {
        return module.exports.execute({ api, event: { ...event, senderID }, args: ["list"], config, Users });
      } else if (choice === "2") {
        return api.sendMessage(`👉 Cú pháp: ${prefix}ptg add <ID_Game>\nVí dụ: ${prefix}ptg add RJHD-ZT9L-LMYY`, threadID, messageID);
      } else if (choice === "3") {
        return api.sendMessage(`👉 Cú pháp: ${prefix}ptg del <ID_Tài_Khoản>`, threadID, messageID);
      } else if (choice === "4") {
        return module.exports.execute({ api, event: { ...event, senderID }, args: ["code"], config, Users });
      } else if (choice === "5") {
        return module.exports.execute({ api, event: { ...event, senderID }, args: ["code", "all"], config, Users });
      } else if (choice === "8") {
        return module.exports.execute({ api, event: { ...event, senderID }, args: ["sync"], config, Users });
      }
    }
  }
};
