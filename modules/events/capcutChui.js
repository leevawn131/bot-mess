const path = require("path");
const { checkCooldown } = require(path.resolve(__dirname, "../utils/cooldown"));

const CURSES = [
    "Tự vác cái tay lên mà mở app CapCut ra tìm! Tao là Bot chứ có phải osin phục vụ mẫu giật giật cho mày đâu mà sai bảo?! 😒",
    "Tay chân lành lặn không biết tự tải CapCut về mà lướt à? Lười vừa thôi con lợn, mẫu cái đầu b***! 🖕",
    "Mẫu mẫu cái củ cải! Mày tưởng tao rảnh háng đi lướt CapCut kiếm mẫu giật giật cho mày đú trend chắc? Tự thân vận động đi! 🙄",
    "Mày bị cụt tay hay mù công nghệ mà không biết mở CapCut lên gõ chữ tìm kiếm? Bot đéo rảnh làm cu li cho mày nhá! 💢",
    "Có cái app CapCut cũng lười mò, bảo sao làm video flop lòi l**! Tự vác điện thoại lên mà tìm, đéo ai rảnh tìm hộ! 💅",
    "Ủa alo? Trả lương tao chưa mà sai vặt như osin vậy? Tự tải CapCut về mà kiếm mẫu, bớt ăn sẵn lại đi bạn ơi! 😤",
    "Mẫu CapCut của mày đây: [App Store / CH Play] -> Gõ \"CapCut\" -> Tự tải về rồi mò bằng chính đôi bàn tay của mày đi! 🖕😌",
    "Bớt đú trend giật giật lại rồi xách mông đi học/đi làm đi con lợn! Mẫu với chả mè, tao vả cho lệch mồm giờ! 🤬"
];

function isCapcutTemplateRequest(text) {
    const s = String(text || "").trim().toLowerCase();
    if (!s.includes("capcut")) return false;

    // Bỏ qua nếu là các câu nói về việc xóa/gỡ app
    if (/^(?:xóa|gỡ|xoa|go)\s+capcut/i.test(s)) return false;

    // 1. Chứa các từ khóa xin / tìm / kiếm / lấy mẫu capcut
    const requestRegex = /(?:tìm|tim|kiếm|kiem|xin|lấy|lay|cho\s+(?:xin|tao|t|mình|tớ)|hộ|giúp|gợi\s*ý|gợi\s*y)\s+(?:.*?(?:mẫu|mau|link|template|video|trend)\s+.*?)?capcut/i;

    // 2. Chứa "mẫu capcut", "link capcut", "template capcut"
    const templateRegex = /(?:mẫu|mau|link|template)\s+capcut/i;

    // 3. Chứa capcut + hành động đòi hỏi ở sau
    const capcutSuffixRegex = /capcut\s+(?:.*?(?:cho\s+(?:tao|t|mình|tớ)|hộ\s+tao|hộ\s+t|hộ|đi|coi|nào|với|đâu|giật\s*giật))/i;

    return requestRegex.test(s) || templateRegex.test(s) || capcutSuffixRegex.test(s);
}

module.exports = {
    name: "capcutChui",
    eventType: ["message", "message_reply"],

    run: async function(Obj) { return this.execute(Obj); },
    execute: async ({ api, event, config }) => {
        const { threadID, messageID, senderID, body } = event;
        const botID = String(api.getCurrentUserID());

        if (!body || senderID === botID) return;

        // Bỏ qua nếu là lệnh có prefix thông thường (để lệnh khác xử lý)
        const prefix = config?.prefix || "!";
        if (body.trim().startsWith(prefix)) return;

        if (!isCapcutTemplateRequest(body)) return;

        // Cooldown 5s cho mỗi nhóm để chống spam làm nghẽn bot
        const cooldown = checkCooldown({
            command: "capcut_chui",
            key: threadID,
            durationMs: 5000
        });
        if (!cooldown.allowed) return;

        const randomCurse = CURSES[Math.floor(Math.random() * CURSES.length)];

        try {
            await api.sendMessage(randomCurse, threadID, messageID);
        } catch (err) {
            console.error("[capcutChui] Lỗi gửi tin nhắn chửi:", err.message || err);
        }
    },
    isCapcutTemplateRequest
};
