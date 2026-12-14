const path = require("path");
const { addLeaveHistoryEntry } = require(path.resolve(__dirname, "../utils/leaveHistory"));
const { isAntioutEnabled } = require(path.resolve(__dirname, "../utils/antioutSettings"));
const { getThreadInfoCached, clearThreadInfoCache } = require(path.resolve(__dirname, "../utils/threadInfo"));

const suppressMap = global.suppressLeaveMap = global.suppressLeaveMap || {};
global.leaveEventSuppressByThread = global.leaveEventSuppressByThread || suppressMap;

async function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function tryReAddUser({ api, threadID, leftID, retries = 2 }) {
    let lastError = "";

    for (let i = 0; i < retries; i++) {
        try {
            if (typeof api.gcmember !== "function") {
                return { ok: false, error: "Thiếu hàm gcmember trong thư viện." };
            }

            const result = await api.gcmember("add", [String(leftID)], String(threadID));
            if (result && result.type === "error_gc") {
                lastError = String(result.error || "Không rõ lý do");
            }

            await wait(1200);
            clearThreadInfoCache(threadID);
            const threadInfo = await getThreadInfoCached(api, threadID);
            const participantSet = new Set((threadInfo?.participantIDs || []).map(id => String(id)));
            if (participantSet.has(String(leftID))) {
                return { ok: true, error: "" };
            }

            if (!lastError) {
                lastError = "Đã gửi lệnh mời lại nhưng chưa thấy thành viên quay lại nhóm.";
            }
        } catch (e) {
            lastError = e?.message || "Không rõ lý do";
        }
    }

    return { ok: false, error: lastError || "Không rõ lý do" };
}

module.exports = {
    name: "leave",
    eventType: ["log:unsubscribe"],
    config: {
        name: "leave",
        eventType: ["log:unsubscribe"]
    },

    run: async function (Obj) {
        return this.execute(Obj);
    },

    execute: async ({ api, event }) => {
        try {
            const { threadID, logMessageBody, logMessageData, author } = event;
            const leftID = logMessageData?.leftParticipantFbId;
            const botID = api.getCurrentUserID();
            const isKickByBody = Boolean(
                logMessageBody &&
                logMessageBody.includes("đã xóa") &&
                logMessageBody.includes("khỏi nhóm")
            );
            const isSelfByBody = Boolean(
                logMessageBody &&
                logMessageBody.includes("đã rời khỏi nhóm")
            );
            const isSelfLeave = String(author) === String(leftID) || (!isKickByBody && isSelfByBody);
            const now = Date.now();
            const antioutEnabled = isAntioutEnabled(threadID);

            if (!leftID) return;

            // Nếu chính con Bot bị kick hoặc tự out, xóa phân công cụm của nhóm này để Cụm khác có thể join lại
            if (leftID == botID) {
                try {
                    const { execute } = require("../utils/database");
                    await execute(`DELETE FROM group_profile_bindings WHERE thread_id = ?`, [String(threadID)]).catch(() => {});
                    console.log(`[🚪] Bot đã rời nhóm ${threadID}. Đã xóa phân công cụm cũ để sẵn sàng nhận luồng mới.`);
                } catch (err) {}
                return;
            }
            const tidKey = String(threadID);
            const suppressUntil = Math.max(
                Number(suppressMap[tidKey] || 0),
                Number(global.leaveEventSuppressByThread?.[tidKey] || 0)
            );
            const shouldSuppressMessage = suppressUntil && now < suppressUntil;
            if (suppressUntil && now >= suppressUntil) {
                delete suppressMap[tidKey];
                if (global.leaveEventSuppressByThread) delete global.leaveEventSuppressByThread[tidKey];
            }

            // --- LOGIC TÁCH TÊN (DÙNG LAST INDEX OF) ---
            let name = "Thành viên";
            
            if (logMessageBody) {
                // TRƯỜNG HỢP 1: BỊ KICK ("...đã xóa [TÊN] khỏi nhóm")
                // Logic: Tìm chữ "đã xóa" CUỐI CÙNG trong câu
                if (logMessageBody.includes("đã xóa") && logMessageBody.includes("khỏi nhóm")) {
                    const actionPhrase = "đã xóa ";
                    const endPhrase = " khỏi nhóm";
                    
                    // Tìm vị trí của chữ "đã xóa" cuối cùng (Tránh tên Admin troll)
                    const lastActionIndex = logMessageBody.lastIndexOf(actionPhrase);
                    
                    if (lastActionIndex !== -1) {
                        // Cắt từ sau chữ "đã xóa" đến trước chữ "khỏi nhóm"
                        const startIndex = lastActionIndex + actionPhrase.length;
                        const endIndex = logMessageBody.indexOf(endPhrase, startIndex);
                        
                        if (endIndex !== -1) {
                            name = logMessageBody.substring(startIndex, endIndex).trim();
                        }
                    }
                }
                
                // TRƯỜNG HỢP 2: TỰ OUT ("[TÊN] đã rời nhóm")
                else if (logMessageBody.includes("đã rời khỏi nhóm")) {
                    const endPhrase = "đã rời khỏi nhóm";
                    const lastEndIndex = logMessageBody.lastIndexOf(endPhrase);
                    
                    if (lastEndIndex !== -1) {
                        name = logMessageBody.substring(0, lastEndIndex).trim();
                    }
                }
            }

            // Fallback 1: Lấy từ RAM global.data.userName hoặc SQLite Database
            if (name === "Thành viên" || name === "") {
                if (global.data?.userName?.has(String(leftID))) {
                    name = global.data.userName.get(String(leftID));
                } else {
                    try {
                        const { execute } = require("../utils/database");
                        const dbRows = await execute("SELECT name FROM messenger_users WHERE psid = ? AND name != 'Người dùng' LIMIT 1", [String(leftID)]);
                        if (dbRows && dbRows[0] && dbRows[0].name) {
                            name = dbRows[0].name;
                        }
                    } catch (e) {}
                }
            }

            // Fallback 2: Nếu vẫn chưa có tên thì gọi API Facebook
            if (name === "Thành viên" || name === "") {
                try {
                    const info = await api.getUserInfo(leftID);
                    if (info && info[leftID]?.name) name = info[leftID].name;
                } catch (e) {}
            }

            addLeaveHistoryEntry(threadID, {
                uid: leftID,
                name,
                leftAt: now,
                action: isSelfLeave ? "self" : "kick",
                actorID: author
            });

            // Nếu thành viên bị cấm vĩnh viễn (cutvv), không kéo lại (antiout) và không gửi tin tạm biệt
            const { isBlocked } = require("../utils/cutvvStorage");
            const blocked = await isBlocked(threadID, leftID);
            if (blocked) {
                return;
            }

            if (antioutEnabled && isSelfLeave) {
                let addBackOk = false;
                let addBackError = "";

                try {
                    const threadInfo = await getThreadInfoCached(api, threadID);
                    const adminIDs = (threadInfo?.adminIDs || []).map((item) => String(item.id));
                    const isBotAdmin = adminIDs.includes(String(botID));

                    if (!isBotAdmin) {
                        addBackError = "Bot chưa có quyền QTV.";
                    } else {
                        const addResult = await tryReAddUser({ api, threadID, leftID, retries: 2 });
                        addBackOk = addResult.ok;
                        addBackError = addResult.error;
                    }
                } catch (e) {
                    addBackError = e?.message || "Không rõ lý do";
                }

                if (addBackOk) {
                    return api.sendMessage(`🛡️ Antiout: ${name} tự rời nhóm và đã được kéo lại.`, threadID);
                }

                if (!shouldSuppressMessage) {
                    return api.sendMessage(`⚠️ Antiout đang bật nhưng không kéo lại được ${name}.\nLý do: ${addBackError}`, threadID);
                }

                return;
            }

            if (shouldSuppressMessage) {
                return;
            }

            // --- VĂN MẪU BỰA (Như cũ) ---
            const kickMessages = [
                "🚑 {name} đã bị sút ra chuồng gà. Thượng lộ bình an!",
                "🌪️ Gió đưa cành trúc la đà, {name} đi bụi cả nhà đều vui.",
                "👋 {name} đã bị đá đít khỏi vũ trụ này. Không tiễn!",
                "🐧 {name} đã bay màu. Chúc bạn may mắn ở server khác!",
                "🚪 Cửa ở kia, {name} lượn đi cho nước nó trong!",
                "⚰️ R.I.P {name}. Thành kính phân ưu."
            ];

            const leaveMessages = [
                "🏃 {name} đã bỏ của chạy lấy người.",
                "🍃 Gió đã cuốn {name} đi xa...",
                "👋 {name} đã tự rời nhóm. Tạm biệt nhé!",
                "👻 {name} đã lẳng lặng rời đi như một bóng ma."
            ];

            let msg = "";
            if (!isSelfLeave) {
                const random = kickMessages[Math.floor(Math.random() * kickMessages.length)];
                msg = random.replace("{name}", name);
            } else {
                const random = leaveMessages[Math.floor(Math.random() * leaveMessages.length)];
                msg = random.replace("{name}", name);
            }

            return api.sendMessage(msg, threadID);

        } catch (e) {
            console.error("Lỗi event leave:", e);
        }
    }
};