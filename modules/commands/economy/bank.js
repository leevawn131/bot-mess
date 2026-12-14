const { getConnection } = require('../../utils/database');
const { checkCooldown } = require('../../utils/cooldown');
const { syncBankPool } = require('../../utils/bankPool');
const { getBotConfig } = require('../../utils/envConfig');
const { info, warn, error } = require('../../utils/logger');
const { getThreadInfoCached } = require('../../utils/threadInfo');
const { parseMoneyAmount } = require('../../utils/parseMoney');
const prefix = process.env.BOT_PREFIX || "!";

// ID CỦA BOSS (Trả tiền lãi cho người gửi tiết kiệm)
function getBossID() {
  const config = getBotConfig();
  return config.adminIDs?.[0] || "100037351338722";
}

// Hàm lấy ngày từ Date object (dùng giờ hệ thống đã là UTC+7)
function getDateString(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}
module.exports = {
    name: "bank",
    description: "Quản lý tiền gửi ngân hàng (lãi 5%/ngày)",
    usage: `\n${prefix}bank gui [số_tiền] → Gửi tiết kiệm (1 lần/ngày)\n${prefix}bank rut [số_tiền] → Rút tiền (phải chờ sang ngày mới)\n${prefix}bank check → Kiểm tra số dư & lãi hiện tại\n${prefix}bank sync → Đồng bộ quỹ ngân hàng (Admin)\n━━━━━━━━━━━━━\n💰 Lãi suất: 5%/ngày (lãi kép)\n⚠️ Gửi 1 lần/ngày, rút phải chờ sang ngày mới`,
    
    execute: async ({ api, event, args, config }) => {
        const { threadID, messageID, senderID } = event;
        const prefix = config?.prefix || "!";

        // Cooldown 5s
        const cooldown = checkCooldown({ command: "bank", key: senderID, durationMs: 5000 });
        if (!cooldown.allowed) {
            return api.sendMessage(`⏳ Vui lòng chờ ${cooldown.timeLeft}s trước khi dùng lại lệnh này.`, threadID, messageID);
        }

        const command = args[0]?.toLowerCase();
        const amountStr = args[1];
        const bossID = getBossID();

        let connection;
        try {
            connection = await getConnection();

            // Lấy thông tin user
            const [userRows] = await connection.execute('SELECT credits, name FROM messenger_users WHERE thread_id = ? AND psid = ?', [String(threadID), senderID]);
            if (userRows.length === 0) {
                return api.sendMessage(`❌ Bạn chưa có tài khoản. Gõ ${prefix}tien để tạo.`, threadID, messageID);
            }

            const userCredits = parseInt(userRows[0].credits);
            const userName = userRows[0].name;

            // Đồng bộ pool thường xuyên để luôn chính xác
            await syncBankPool(connection);

            // === SYNC BANK POOL THỦ CÔNG (ADMIN/BOSS) ===
            if (["sync"].includes(command)) {
                const isBoss = senderID === bossID;
                let isThreadAdmin = false;

                try {
                    const threadInfo = await getThreadInfoCached(api, threadID);
                    if (threadInfo?.isGroup && Array.isArray(threadInfo.adminIDs)) {
                        isThreadAdmin = threadInfo.adminIDs.some(admin => String(admin.id) === String(senderID));
                    }
                } catch (err) {}

                if (!isBoss && !isThreadAdmin) {
                    return api.sendMessage(`❌ Chỉ Boss hoặc Admin nhóm mới dùng được ${prefix}bank sync.`, threadID, messageID);
                }

                const totalBalance = await syncBankPool(connection);
                return api.sendMessage(
                    `✅ ĐỒNG BỘ BANK_POOL THÀNH CÔNG!\n🏦 Tổng quỹ hiện tại: ${totalBalance.toLocaleString('vi-VN')} credits`,
                    threadID,
                    messageID
                );
            }

            // === GỬI TIỀN VÀO BANK ===
            if (["gui", "deposit", "save"].includes(command)) {
                let amount = 0;
                if (amountStr === "all") {
                    amount = userCredits;
                } else {
                    amount = parseMoneyAmount(amountStr);
                }

                if (isNaN(amount) || amount <= 0) {
                    return api.sendMessage(`⚠️ Số tiền không hợp lệ.\nVí dụ: ${prefix}bank gui 50000`, threadID, messageID);
                }

                if (userCredits < amount) {
                    return api.sendMessage(`💸 Không đủ tiền! Có: ${userCredits.toLocaleString('vi-VN')}`, threadID, messageID);
                }

                // Check xem đã gửi trong ngày hôm nay chưa
                const [bankRows] = await connection.execute('SELECT * FROM bank_accounts WHERE thread_id = ? AND psid = ?', [String(threadID), senderID]);
                if (bankRows.length > 0) {
                    const lastDeposit = new Date(bankRows[0].last_deposit);
                    const now = new Date();
                    
                    // Kiểm tra xem đã sang ngày tiếp theo chưa (dựa trên ngày lịch)
                    const lastDepositDay = getDateString(lastDeposit);
                    const nowDay = getDateString(now);
                    
                    if (lastDepositDay === nowDay) {
                        const tomorrowStart = new Date(now);
                        tomorrowStart.setDate(tomorrowStart.getDate() + 1);
                        tomorrowStart.setHours(0, 0, 0, 0);
                        
                        const hoursRemaining = Math.ceil((tomorrowStart - now) / (1000 * 60 * 60));
                        
                        return api.sendMessage(
                            `⏳ BạN ĐÃ GỮI TIỀN HÔM NAY!\n━━━━━━━━━━━━━\n⏰ Có thể gửi lại: ngày mai từ 00:00 (UTC+7)\n⏳ Còn lại: ~${hoursRemaining}h`,
                            threadID,
                            messageID
                        );
                    }
                }

                await connection.beginTransaction();
                try {
                    // Trừ tiền ví
                    await connection.execute('UPDATE messenger_users SET credits = credits - ? WHERE thread_id = ? AND psid = ?', [amount, String(threadID), senderID]);

                    // Lấy hoặc tạo tài khoản bank
                    const now = new Date();
                    if (bankRows.length === 0) {
                        // Tạo tài khoản mới
                        await connection.execute(
                            'INSERT INTO bank_accounts (thread_id, psid, balance, last_bank_check, last_deposit) VALUES (?, ?, ?, ?, ?)',
                            [String(threadID), senderID, amount, now, now]
                        );
                    } else {
                        // Cộng vào tài khoản có sẵn
                        await connection.execute(
                            'UPDATE bank_accounts SET balance = balance + ?, last_deposit = ? WHERE thread_id = ? AND psid = ?',
                            [amount, now, String(threadID), senderID]
                        );
                    }

                    // Đồng bộ bank pool theo tổng thực tế
                    await syncBankPool(connection);

                    await connection.commit();

                    return api.sendMessage(
                        `✅ GỬI TIỀN THÀNH CÔNG!\n👤 ${userName}\n💰 Số tiền: ${amount.toLocaleString('vi-VN')}\n🏦 Lãi suất: 5%/ngày (lãi kép)\n━━━━━━━━━━━━━\n💡 Dùng ${prefix}bank check để cập nhật lãi\n⏳ Có thể rút sau 24h + check lãi`,
                        threadID,
                        messageID
                    );
                } catch (err) {
                    await connection.rollback();
                    throw err;
                }
            }

            // === RÚT TIỀN TỪ BANK ===
            else if (["rut", "withdraw", "wd"].includes(command)) {
                const [bankRows] = await connection.execute('SELECT * FROM bank_accounts WHERE thread_id = ? AND psid = ?', [String(threadID), senderID]);
                
                if (bankRows.length === 0 || bankRows[0].balance <= 0) {
                    return api.sendMessage(`❌ Bạn chưa có tiền trong ngân hàng.\n💡 Dùng ${prefix}bank gui để gửi tiền.`, threadID, messageID);
                }

                const now = new Date();
                const lastDeposit = new Date(bankRows[0].last_deposit);
                const lastCheck = new Date(bankRows[0].last_bank_check);

                // Kiểm tra điều kiện 1: Đã sang ngày tiếp theo kể từ lần gửi cuối chưa
                const lastDepositDay = getDateString(lastDeposit);
                const nowDay = getDateString(now);
                
                if (lastDepositDay === nowDay) {
                    const tomorrowStart = new Date(now);
                    tomorrowStart.setDate(tomorrowStart.getDate() + 1);
                    tomorrowStart.setHours(0, 0, 0, 0);
                    
                    const hoursRemaining = Math.ceil((tomorrowStart - now) / (1000 * 60 * 60));
                    
                    return api.sendMessage(
                        `⏳ CHƯA ĐỦ NGÀY!\n━━━━━━━━━━━━━\n⏰ Cần chờ đến ngày mai từ 00:00 (UTC+7)\n⏱️ Còn lại: ~${hoursRemaining}h`,
                        threadID,
                        messageID
                    );
                }

                // Kiểm tra điều kiện 2: Nếu đang có tiền lãi chưa chốt (>= 1 chu kỳ 24h ở ngày khác), yêu cầu check lãi trước khi rút
                const lastCheckDayForWithdraw = getDateString(lastCheck);
                const pendingInterestDays = lastCheckDayForWithdraw !== nowDay
                    ? Math.max(0, Math.floor((now - lastCheck) / (1000 * 60 * 60 * 24)))
                    : 0;
                if (pendingInterestDays >= 1) {
                    return api.sendMessage(
                        `⚠️ VUI LÒNG CHECK TRƯỚC KHI RÚT!\n━━━━━━━━━━━━━\n💡 Gõ ${prefix}bank check để cập nhật lãi (${pendingInterestDays} ngày)\n➡️ Sau đó mới rút tiền được`,
                        threadID,
                        messageID
                    );
                }

                const bankBalance = parseInt(bankRows[0].balance);
                let amount = 0;
                
                if (amountStr === "all") {
                    amount = bankBalance;
                } else {
                    amount = parseMoneyAmount(amountStr);
                }

                if (isNaN(amount) || amount <= 0) {
                    return api.sendMessage(`⚠️ Số tiền không hợp lệ.\nVí dụ: ${prefix}bank rut 50000`, threadID, messageID);
                }

                if (bankBalance < amount) {
                    return api.sendMessage(
                        `💸 Số dư không đủ!\n🏦 Số dư bank: ${bankBalance.toLocaleString('vi-VN')}`,
                        threadID,
                        messageID
                    );
                }

                await connection.beginTransaction();
                try {
                    // Cộng tiền vào ví
                    await connection.execute('UPDATE messenger_users SET credits = credits + ? WHERE thread_id = ? AND psid = ?', [amount, String(threadID), senderID]);

                    // Trừ tiền từ bank
                    await connection.execute('UPDATE bank_accounts SET balance = balance - ? WHERE thread_id = ? AND psid = ?', [amount, String(threadID), senderID]);

                    // Đồng bộ bank pool theo tổng thực tế
                    await syncBankPool(connection);

                    await connection.commit();

                    const remainingBank = bankBalance - amount;
                    return api.sendMessage(
                        `✅ RÚT TIỀN THÀNH CÔNG!\n👤 ${userName}\n💰 Số tiền: ${amount.toLocaleString('vi-VN')}\n🏦 Còn lại trong bank: ${remainingBank.toLocaleString('vi-VN')}`,
                        threadID,
                        messageID
                    );
                } catch (err) {
                    await connection.rollback();
                    throw err;
                }
            }

            // === KIỂM TRA SỐ DƯ + CẬP NHẬT LÃI ===
            else if (["check", "balance", "bal"].includes(command)) {
                const [bankRows] = await connection.execute('SELECT * FROM bank_accounts WHERE thread_id = ? AND psid = ?', [String(threadID), senderID]);
                
                if (bankRows.length === 0) {
                    return api.sendMessage(
                        `🏦 TÀI KHOẢN NGÂN HÀNG\n━━━━━━━━━━━━━\n👤 ${userName}\n💰 Số dư: 0\n━━━━━━━━━━━━━\n💡 Dùng ${prefix}bank gui để gửi tiền`,
                        threadID,
                        messageID
                    );
                }

                const lastCheck = new Date(bankRows[0].last_bank_check);
                const now = new Date();
                let balance = parseInt(bankRows[0].balance);

                // Tính số ngày từ lần check cuối (dựa trên ngày lịch)
                const lastCheckDay = getDateString(lastCheck);
                const nowDay = getDateString(now);
                
                // Nếu cùng ngày thì số ngày là 0, nếu khác ngày thì tính thẳng
                let daysPassed = 0;
                if (lastCheckDay !== nowDay) {
                    daysPassed = Math.max(0, Math.floor((now - lastCheck) / (1000 * 60 * 60 * 24)));
                }

                let interestEarned = 0;
                let newBalance = balance;

                if (daysPassed >= 1) {
                    // Tính lãi kép: balance × (1 + 0.05)^n, tiến mốc last_bank_check đúng bội số 24h để không mất giờ lẻ (DB-08)
                    const nextCheckTime = new Date(lastCheck.getTime() + daysPassed * 24 * 60 * 60 * 1000);
                    newBalance = Math.floor(balance * Math.pow(1.05, daysPassed));
                    interestEarned = newBalance - balance;

                    if (interestEarned > 0) {
                        await connection.beginTransaction();
                        try {
                            // Cập nhật số dư mới
                            await connection.execute(
                                'UPDATE bank_accounts SET balance = ?, last_bank_check = ? WHERE thread_id = ? AND psid = ?',
                                [newBalance, nextCheckTime, String(threadID), senderID]
                            );

                            // Đồng bộ bank pool theo tổng thực tế
                            await syncBankPool(connection);

                            // Trừ tiền boss
                            await connection.execute(
                                'UPDATE messenger_users SET credits = credits - ? WHERE thread_id = ? AND psid = ?',
                                [interestEarned, String(threadID), bossID]
                            );

                            await connection.commit();

                            return api.sendMessage(
                                `🏦 CẬP NHẬT LÃI THÀNH CÔNG!\n━━━━━━━━━━━━━\n👤 ${userName}\n💰 Số dư cũ: ${balance.toLocaleString('vi-VN')}\n📈 Lãi ${daysPassed} ngày (5%/ngày): +${interestEarned.toLocaleString('vi-VN')}\n💵 Số dư mới: ${newBalance.toLocaleString('vi-VN')}\n━━━━━━━━━━━━━\n✅ Bây giờ có thể rút tiền!`,
                                threadID,
                                messageID
                            );
                        } catch (err) {
                            await connection.rollback();
                            throw err;
                        }
                    } else {
                        await connection.execute(
                            'UPDATE bank_accounts SET last_bank_check = ? WHERE thread_id = ? AND psid = ?',
                            [nextCheckTime, String(threadID), senderID]
                        );
                    }
                }
                // [DB-08] Khi chưa đủ 24h (daysPassed < 1), TUYỆT ĐỐI KHÔNG ghi đè last_bank_check = now để tránh reset đồng hồ lãi!

                // Tính thời gian thực tế đến kỳ lãi 24h tiếp theo (kết hợp điều kiện qua ngày mới)
                const tomorrowStart = new Date(now);
                tomorrowStart.setDate(tomorrowStart.getDate() + 1);
                tomorrowStart.setHours(0, 0, 0, 0);
                const nextCycleAt = Math.max(tomorrowStart.getTime(), lastCheck.getTime() + 24 * 60 * 60 * 1000);
                const hoursUntilNextDay = Math.max(1, Math.ceil((nextCycleAt - now.getTime()) / (1000 * 60 * 60)));

                return api.sendMessage(
                    `🏦 TÀI KHOẢN NGÂN HÀNG\n━━━━━━━━━━━━━\n👤 ${userName}\n💰 Số dư: ${newBalance.toLocaleString('vi-VN')}\n📊 Lãi suất: 5%/ngày\n⏰ Lãi kế tiếp: ~${hoursUntilNextDay}h\n━━━━━━━━━━━━━\n💡 Dùng ${prefix}bank rut để rút tiền`,
                    threadID,
                    messageID
                );
            }

            // HƯỚNG DẪN
            else {
                return api.sendMessage(
                    `🏦 NGÂN HÀNG - HƯỚNG DẪN\n━━━━━━━━━━━━━\n📥 ${prefix}bank gui [số_tiền] - Gửi tiền\n📤 ${prefix}bank rut [số_tiền] - Rút tiền\n🔍 ${prefix}bank check - Kiểm tra & cập nhật lãi\n🛠️ ${prefix}bank sync - Đồng bộ bank_pool (Boss/Admin)\n━━━━━━━━━━━━━\n💰 Lãi suất: 5%/ngày (lãi kép)\n⚠️ Quy tắc rút tiền:\n  • Phải chờ sang ngày tiếp theo (00:00 UTC+7)\n  • Phải dùng ${prefix}bank check để cập nhật lãi\n  • Sau đó mới có thể rút\n📝 Chỉ được gửi 1 lần/ngày (tính theo ngày lịch)`,
                    threadID,
                    messageID
                );
            }

        } catch (e) {
            error("Bank system error", { error: e.message, command, senderID });
            return api.sendMessage("❌ Lỗi hệ thống ngân hàng.", threadID, messageID);
        } finally {
            if (connection) connection.release();
        }
    }
};
