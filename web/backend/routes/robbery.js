const express = require('express');
const path = require('path');
const { verifyGameSession } = require('../middleware/auth');
const { getConnection } = require(path.resolve(__dirname, '../../../modules/utils/database'));
const { consumeEnergy, readAndSyncEnergy } = require(path.resolve(__dirname, '../../../modules/utils/energySystem'));
const { syncBankPool } = require(path.resolve(__dirname, '../../../modules/utils/bankPool'));

const router = express.Router();

// Middleware xác thực phiên game
const verifyGameToken = verifyGameSession;

// Hằng số cốt lõi từ modules/commands/economy/cuop.js
const BOSS_ID = '100037351338722';
const ROB_TAX_RATE = 0.08; // 8% thuế nộp Boss
const COOLDOWN_MS = 180000; // 3 phút = 180,000 ms
const ENERGY_COST = 20;

// Bộ nhớ RAM quản lý Cooldown cướp bóc theo PSID
const robberyCooldowns = new Map();

/**
 * GET /api/robbery/status
 * Trả về trạng thái tù, cooldown, thể lực, kho ngân hàng và 8 mục tiêu khả nghi
 */
router.get('/status', verifyGameToken, async (req, res) => {
    const { psid, thread_id } = req.gameSession;
    let connection;

    try {
        connection = await getConnection();

        // 1. Kiểm tra tình trạng Tù giam
        const [jailRows] = await connection.execute(
            `SELECT jail_until, reason, 
                    CAST(strftime('%s', jail_until) - strftime('%s', datetime('now', 'localtime')) AS INTEGER) AS remaining_seconds 
             FROM user_jail 
             WHERE thread_id = ? AND psid = ? AND jail_until > datetime('now', 'localtime')`,
            [String(thread_id), String(psid)]
        );

        let inJail = false;
        let jailUntil = null;
        let remainingJailSeconds = 0;
        let jailReason = null;

        if (jailRows.length > 0 && jailRows[0].remaining_seconds > 0) {
            inJail = true;
            jailUntil = jailRows[0].jail_until;
            remainingJailSeconds = Math.max(0, jailRows[0].remaining_seconds);
            jailReason = jailRows[0].reason || 'Phạm tội';
        }

        // 2. Kiểm tra Cooldown cướp
        const lastRob = robberyCooldowns.get(String(psid)) || 0;
        const now = Date.now();
        const timePassed = now - lastRob;
        const inCooldown = timePassed < COOLDOWN_MS;
        const cooldownSeconds = inCooldown ? Math.ceil((COOLDOWN_MS - timePassed) / 1000) : 0;

        // 3. Đồng bộ & lấy thể lực
        const energyData = await readAndSyncEnergy(connection, String(thread_id), String(psid));
        const currentEnergy = energyData.ok ? energyData.energy : 100;
        const maxEnergy = energyData.ok ? energyData.maxEnergy : 100;

        // 4. Lấy số dư ví của user
        const [userRows] = await connection.execute(
            'SELECT credits, name, vip_until FROM messenger_users WHERE thread_id = ? AND psid = ?',
            [String(thread_id), String(psid)]
        );
        const userCredits = userRows.length > 0 ? (parseInt(userRows[0].credits, 10) || 0) : 0;
        const userName = userRows.length > 0 ? (userRows[0].name || 'Người chơi') : 'Người chơi';

        // 5. Đồng bộ và lấy số dư kho bạc ngân hàng
        await syncBankPool(connection);
        const [poolRows] = await connection.execute(
            'SELECT total_balance FROM bank_pool WHERE id = 1'
        );
        const bankPool = poolRows.length > 0 ? (parseInt(poolRows[0].total_balance, 10) || 0) : 0;

        // 6. Lấy danh sách Top 8 "Mục tiêu khả nghi" (loại trừ chính user, credits >= 1000)
        const [targetsRows] = await connection.execute(
            `SELECT u.psid, u.name, u.credits, u.vip_until,
                    a.effect_value, a.uses_left
             FROM messenger_users u
             LEFT JOIN active_effects a 
                    ON u.psid = a.psid 
                   AND a.effect_type = 'protect_rob' 
                   AND a.uses_left > 0
             WHERE u.thread_id = ? 
               AND u.psid != ? 
               AND u.credits >= 1000
             ORDER BY u.credits DESC
             LIMIT 8`,
            [String(thread_id), String(psid)]
        );

        const currentDate = new Date();
        const targets = targetsRows.map(t => {
            const hasShield = Boolean(t.uses_left && t.uses_left > 0);
            const hasVIP = Boolean(t.vip_until && new Date(t.vip_until) > currentDate);
            return {
                psid: String(t.psid),
                name: t.name || 'Người ẩn danh',
                credits: parseInt(t.credits, 10) || 0,
                hasShield,
                shieldUses: hasShield ? (parseInt(t.uses_left, 10) || 0) : 0,
                shieldPower: hasShield ? (parseInt(t.effect_value, 10) || 0) : 0,
                hasVIP
            };
        });

        return res.json({
            success: true,
            inJail,
            jailUntil,
            remainingJailSeconds,
            jailReason,
            inCooldown,
            cooldownSeconds,
            currentEnergy,
            maxEnergy,
            userCredits,
            userName,
            bankPool,
            energyCost: ENERGY_COST,
            targets
        });

    } catch (err) {
        console.error('❌ [Robbery API] Lỗi GET /status:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi máy chủ khi tải trạng thái cướp bóc: ' + err.message
        });
    } finally {
        if (connection && typeof connection.release === 'function') {
            connection.release();
        }
    }
});

/**
 * POST /api/robbery/bank
 * Đột kích kho bạc ngân hàng
 */
router.post('/bank', verifyGameToken, async (req, res) => {
    const { psid, thread_id } = req.gameSession;
    let connection;

    try {
        connection = await getConnection();

        // 1. Kiểm tra tù
        const [jailRows] = await connection.execute(
            `SELECT jail_until, reason,
                    CAST(strftime('%s', jail_until) - strftime('%s', datetime('now', 'localtime')) AS INTEGER) AS remaining_seconds 
             FROM user_jail 
             WHERE thread_id = ? AND psid = ? AND jail_until > datetime('now', 'localtime')`,
            [String(thread_id), String(psid)]
        );

        if (jailRows.length > 0 && jailRows[0].remaining_seconds > 0) {
            return res.status(400).json({
                success: false,
                status: 'in_jail',
                message: `Bạn đang bị giam giữ trong tù! Án phạt còn ${Math.ceil(jailRows[0].remaining_seconds / 60)} phút.`,
                remainingSeconds: jailRows[0].remaining_seconds,
                reason: jailRows[0].reason
            });
        }

        // 2. Kiểm tra Cooldown 180s
        const lastRob = robberyCooldowns.get(String(psid)) || 0;
        const now = Date.now();
        const timePassed = now - lastRob;
        if (timePassed < COOLDOWN_MS) {
            const timeLeft = Math.ceil((COOLDOWN_MS - timePassed) / 1000);
            return res.status(400).json({
                success: false,
                status: 'cooldown',
                message: `Đang bị truy nã gắt gao! Hãy trốn kỹ ${timeLeft} giây nữa.`,
                timeLeft
            });
        }

        // 3. Trừ 20 thể lực
        const energyUse = await consumeEnergy(connection, String(thread_id), String(psid), ENERGY_COST);
        if (!energyUse.ok) {
            return res.status(400).json({
                success: false,
                status: 'not_enough_energy',
                message: energyUse.message || 'Không đủ 20 thể lực để đi cướp!',
                currentEnergy: energyUse.energy,
                maxEnergy: energyUse.maxEnergy
            });
        }

        // 4. Lấy thông tin kẻ cướp & kiểm tra credits >= 10,000
        const [senderRows] = await connection.execute(
            'SELECT credits, name FROM messenger_users WHERE thread_id = ? AND psid = ?',
            [String(thread_id), String(psid)]
        );
        if (senderRows.length === 0) {
            return res.status(400).json({
                success: false,
                status: 'no_account',
                message: 'Chưa có tài khoản tại nhóm này.'
            });
        }

        const senderCredits = parseInt(senderRows[0].credits, 10) || 0;
        if (senderCredits < 10000) {
            return res.status(400).json({
                success: false,
                status: 'not_enough_credits',
                message: 'Bạn cần ít nhất 10,000 credits để làm vốn mua vũ khí đột kích ngân hàng!'
            });
        }

        // 5. Đồng bộ bank_pool và kiểm tra số dư kho bạc
        await syncBankPool(connection);
        const [poolRows] = await connection.execute(
            'SELECT total_balance FROM bank_pool WHERE id = 1'
        );
        const poolBalance = poolRows.length > 0 ? (parseInt(poolRows[0].total_balance, 10) || 0) : 0;

        if (poolBalance <= 0) {
            return res.status(400).json({
                success: false,
                status: 'empty_bank',
                message: 'Kho bạc ngân hàng hiện đang trống rỗng. Không có tiền để cướp!'
            });
        }

        // 6. Tính toán tỷ lệ thắng (Mặc định 19%, Boss = 100%)
        let winRate = 0.19;
        if (String(psid) === String(BOSS_ID)) {
            winRate = 1.0;
        }

        const isSuccess = Math.random() < winRate;

        // Đánh dấu thời gian cooldown
        robberyCooldowns.set(String(psid), Date.now());

        if (isSuccess) {
            // === CƯỚP NGÂN HÀNG THÀNH CÔNG ===
            const percent = Math.floor(Math.random() * 11) + 5; // 5% - 15%
            const rawSteal = Math.floor((poolBalance * percent) / 100);
            const stealAmount = Math.min(rawSteal, poolBalance);

            // Bắt đầu giao dịch atomic
            await connection.beginTransaction();
            let totalStolen = 0;
            let newBalance = senderCredits;

            try {
                // Lấy tất cả user có tiền gửi trong ngân hàng
                const [bankUsers] = await connection.execute(
                    'SELECT psid, balance FROM bank_accounts WHERE thread_id = ? AND balance > 0',
                    [String(thread_id)]
                );

                if (bankUsers.length > 0) {
                    const sharePerUser = Math.max(1, Math.floor(stealAmount / bankUsers.length));

                    for (const user of bankUsers) {
                        const deduct = Math.min(sharePerUser, user.balance);
                        await connection.execute(
                            'UPDATE bank_accounts SET balance = balance - ? WHERE thread_id = ? AND psid = ?',
                            [deduct, String(thread_id), String(user.psid)]
                        );
                        totalStolen += deduct;
                    }
                }

                // Đồng bộ lại bank_pool
                await syncBankPool(connection);

                // Thuế cướp 8% chuyển Boss
                const taxAmount = Math.floor(totalStolen * ROB_TAX_RATE);
                const netGain = Math.max(0, totalStolen - taxAmount);

                // Cộng tiền thực nhận cho kẻ cướp
                await connection.execute(
                    'UPDATE messenger_users SET credits = credits + ? WHERE thread_id = ? AND psid = ?',
                    [netGain, String(thread_id), String(psid)]
                );

                // Nộp thuế cho Boss nếu kẻ cướp không phải Boss
                if (taxAmount > 0 && String(psid) !== String(BOSS_ID)) {
                    await connection.execute(
                        'UPDATE messenger_users SET credits = credits + ? WHERE thread_id = ? AND psid = ?',
                        [taxAmount, String(thread_id), String(BOSS_ID)]
                    );
                }

                await connection.commit();

                newBalance = senderCredits + netGain;

                return res.json({
                    success: true,
                    status: 'success',
                    stolenAmount: totalStolen,
                    taxAmount,
                    netGain,
                    newBalance,
                    energy: energyUse.energy,
                    maxEnergy: energyUse.maxEnergy,
                    message: `Đột kích kho bạc thành công! Bạn cướp được ${totalStolen.toLocaleString('vi-VN')} Xu (Thuế 8%: -${taxAmount.toLocaleString('vi-VN')} Xu).`
                });

            } catch (txErr) {
                await connection.rollback();
                throw txErr;
            }

        } else {
            // === CƯỚP NGÂN HÀNG THẤT BẠI ===
            const fine = 100000; // Phạt 100K xu
            const jailHours = 1;

            await connection.beginTransaction();
            let newBalance = senderCredits;

            try {
                // Phạt trừ tiền kẻ cướp
                await connection.execute(
                    'UPDATE messenger_users SET credits = credits - ? WHERE thread_id = ? AND psid = ?',
                    [fine, String(thread_id), String(psid)]
                );

                // Nộp phạt cho Boss (nếu kẻ cướp không phải Boss)
                if (String(psid) !== String(BOSS_ID)) {
                    await connection.execute(
                        'UPDATE messenger_users SET credits = credits + ? WHERE thread_id = ? AND psid = ?',
                        [fine, String(thread_id), String(BOSS_ID)]
                    );
                }

                // Tống vào tù 1 tiếng
                await connection.execute(
                    `INSERT INTO user_jail (thread_id, psid, jail_until, reason) 
                     VALUES (?, ?, datetime('now', 'localtime', '+1 hour'), 'Cướp ngân hàng') 
                     ON CONFLICT(thread_id, psid) DO UPDATE SET jail_until = excluded.jail_until, reason = excluded.reason`,
                    [String(thread_id), String(psid)]
                );

                await connection.commit();

                newBalance = senderCredits - fine;

                return res.json({
                    success: false,
                    status: 'fail',
                    fine,
                    jailHours,
                    reason: 'Bị đặc nhiệm tóm sống tại két sắt kho bạc',
                    newBalance,
                    energy: energyUse.energy,
                    maxEnergy: energyUse.maxEnergy,
                    message: 'Bị lực lượng đặc nhiệm vây bắt tại két sắt! Bị phạt 100,000 Xu và vào tù giam 1 giờ.'
                });

            } catch (txErr) {
                await connection.rollback();
                throw txErr;
            }
        }

    } catch (err) {
        console.error('❌ [Robbery API] Lỗi POST /bank:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi máy chủ khi cướp ngân hàng: ' + err.message
        });
    } finally {
        if (connection && typeof connection.release === 'function') {
            connection.release();
        }
    }
});

/**
 * POST /api/robbery/pvp
 * Trấn lột người chơi khác trong nhóm
 */
router.post('/pvp', verifyGameToken, async (req, res) => {
    const { psid, thread_id } = req.gameSession;
    const { targetPsid } = req.body;

    if (!targetPsid) {
        return res.status(400).json({
            success: false,
            message: 'Vui lòng chọn một mục tiêu để trấn lột!'
        });
    }

    if (String(targetPsid) === String(psid)) {
        return res.status(400).json({
            success: false,
            message: 'Không thể tự cướp chính mình!'
        });
    }

    let connection;

    try {
        connection = await getConnection();

        // 1. Kiểm tra tù kẻ cướp
        const [jailRows] = await connection.execute(
            `SELECT jail_until, reason,
                    CAST(strftime('%s', jail_until) - strftime('%s', datetime('now', 'localtime')) AS INTEGER) AS remaining_seconds 
             FROM user_jail 
             WHERE thread_id = ? AND psid = ? AND jail_until > datetime('now', 'localtime')`,
            [String(thread_id), String(psid)]
        );

        if (jailRows.length > 0 && jailRows[0].remaining_seconds > 0) {
            return res.status(400).json({
                success: false,
                status: 'in_jail',
                message: `Bạn đang ở tù! Còn ${Math.ceil(jailRows[0].remaining_seconds / 60)} phút mới được ra.`,
                remainingSeconds: jailRows[0].remaining_seconds,
                reason: jailRows[0].reason
            });
        }

        // 2. Kiểm tra Cooldown 180s
        const lastRob = robberyCooldowns.get(String(psid)) || 0;
        const now = Date.now();
        const timePassed = now - lastRob;
        if (timePassed < COOLDOWN_MS) {
            const timeLeft = Math.ceil((COOLDOWN_MS - timePassed) / 1000);
            return res.status(400).json({
                success: false,
                status: 'cooldown',
                message: `Đang bị truy nã! Hãy ẩn nấp thêm ${timeLeft} giây.`,
                timeLeft
            });
        }

        // 3. Trừ 20 thể lực
        const energyUse = await consumeEnergy(connection, String(thread_id), String(psid), ENERGY_COST);
        if (!energyUse.ok) {
            return res.status(400).json({
                success: false,
                status: 'not_enough_energy',
                message: energyUse.message || 'Không đủ 20 thể lực để đi cướp!',
                currentEnergy: energyUse.energy,
                maxEnergy: energyUse.maxEnergy
            });
        }

        // 4. Lấy thông tin 2 người chơi
        const [usersRows] = await connection.execute(
            'SELECT psid, credits, name, vip_until FROM messenger_users WHERE thread_id = ? AND psid IN (?, ?)',
            [String(thread_id), String(psid), String(targetPsid)]
        );

        const senderData = usersRows.find(u => String(u.psid) === String(psid));
        const targetData = usersRows.find(u => String(u.psid) === String(targetPsid));

        if (!senderData || senderData.credits < 1000) {
            return res.status(400).json({
                success: false,
                status: 'not_enough_credits',
                message: 'Bạn cần ít nhất 1,000 credits để làm vốn mua súng đi cướp!'
            });
        }

        if (!targetData || targetData.credits < 1000) {
            const targetName = targetData ? targetData.name : 'Nạn nhân';
            return res.status(400).json({
                success: false,
                status: 'target_too_poor',
                message: `${targetName} quá nghèo (dưới 1,000 Xu), cướp không bõ dính răng!`
            });
        }

        const targetName = targetData.name || 'Nạn nhân';
        const isBossRobber = String(psid) === String(BOSS_ID);

        // 5. Kiểm tra Khiên bảo vệ & VIP của nạn nhân
        const [shieldRows] = await connection.execute(
            'SELECT effect_value, uses_left FROM active_effects WHERE psid = ? AND effect_type = "protect_rob" AND uses_left > 0',
            [String(targetPsid)]
        );
        const hasShield = shieldRows.length > 0;
        const targetHasVIP = Boolean(targetData.vip_until && new Date(targetData.vip_until) > new Date());

        // 6. Tính toán tỷ lệ thắng
        let winRate = 0.3; // Mặc định 30% thắng

        if (isBossRobber) {
            winRate = 1.0; // Boss đi cướp thắng 100%
        } else if (String(targetPsid) === String(BOSS_ID)) {
            winRate = 0.0; // Cướp Boss luôn thua
        } else if (hasShield) {
            const shieldPower = (shieldRows[0].effect_value || 50) / 100;
            winRate = winRate * (1 - shieldPower);
        }

        const isSuccess = isBossRobber ? true : Math.random() < winRate;

        // Đánh dấu thời gian cooldown
        robberyCooldowns.set(String(psid), Date.now());

        if (isSuccess) {
            // === CƯỚP THÀNH CÔNG ===
            const percent = Math.floor(Math.random() * 11) + 10; // 10% - 20%
            let stealAmount = Math.floor((targetData.credits * percent) / 100);

            // Nạn nhân có VIP giảm 5% thiệt hại (Boss bỏ qua VIP)
            if (targetHasVIP && !isBossRobber) {
                stealAmount = Math.floor(stealAmount * 0.95);
            }

            const taxAmount = Math.floor(stealAmount * ROB_TAX_RATE);
            const netGain = Math.max(0, stealAmount - taxAmount);

            await connection.beginTransaction();
            let newBalance = senderData.credits;

            try {
                // Trừ tiền nạn nhân
                await connection.execute(
                    'UPDATE messenger_users SET credits = credits - ? WHERE thread_id = ? AND psid = ?',
                    [stealAmount, String(thread_id), String(targetPsid)]
                );

                // Cộng tiền cho kẻ cướp
                await connection.execute(
                    'UPDATE messenger_users SET credits = credits + ? WHERE thread_id = ? AND psid = ?',
                    [netGain, String(thread_id), String(psid)]
                );

                // Nộp thuế cho Boss nếu kẻ cướp không phải Boss
                if (taxAmount > 0 && !isBossRobber) {
                    await connection.execute(
                        'UPDATE messenger_users SET credits = credits + ? WHERE thread_id = ? AND psid = ?',
                        [taxAmount, String(thread_id), String(BOSS_ID)]
                    );
                }

                // Trừ 1 lượt dùng khiên của nạn nhân (nếu có)
                if (hasShield && !isBossRobber) {
                    await connection.execute(
                        'UPDATE active_effects SET uses_left = uses_left - 1 WHERE psid = ? AND effect_type = "protect_rob"',
                        [String(targetPsid)]
                    );
                    await connection.execute(
                        'DELETE FROM active_effects WHERE uses_left <= 0'
                    );
                }

                await connection.commit();

                newBalance = senderData.credits + netGain;

                return res.json({
                    success: true,
                    status: 'success',
                    targetName,
                    stolenAmount: stealAmount,
                    taxAmount,
                    netGain,
                    newBalance,
                    energy: energyUse.energy,
                    maxEnergy: energyUse.maxEnergy,
                    hasShield,
                    targetHasVIP,
                    message: `Trấn lột thành công ${stealAmount.toLocaleString('vi-VN')} Xu từ ${targetName}! Thực nhận: +${netGain.toLocaleString('vi-VN')} Xu.`
                });

            } catch (txErr) {
                await connection.rollback();
                throw txErr;
            }

        } else {
            // === CƯỚP THẤT BẠI ===
            const fine = (String(targetPsid) === String(BOSS_ID)) ? 10000 : 2000;
            const jailMinutes = 3;

            await connection.beginTransaction();
            let newBalance = senderData.credits;

            try {
                // Trừ tiền phạt kẻ cướp
                await connection.execute(
                    'UPDATE messenger_users SET credits = credits - ? WHERE thread_id = ? AND psid = ?',
                    [fine, String(thread_id), String(psid)]
                );

                // Nộp phạt cho Boss (nếu kẻ cướp không phải Boss)
                if (!isBossRobber) {
                    await connection.execute(
                        'UPDATE messenger_users SET credits = credits + ? WHERE thread_id = ? AND psid = ?',
                        [fine, String(thread_id), String(BOSS_ID)]
                    );
                }

                // Vào tù 3 phút
                await connection.execute(
                    `INSERT INTO user_jail (thread_id, psid, jail_until, reason) 
                     VALUES (?, ?, datetime('now', 'localtime', '+3 minutes'), 'Cướp fail') 
                     ON CONFLICT(thread_id, psid) DO UPDATE SET jail_until = excluded.jail_until, reason = excluded.reason`,
                    [String(thread_id), String(psid)]
                );

                await connection.commit();

                newBalance = senderData.credits - fine;

                return res.json({
                    success: false,
                    status: 'fail',
                    fine,
                    jailMinutes,
                    targetName,
                    newBalance,
                    energy: energyUse.energy,
                    maxEnergy: energyUse.maxEnergy,
                    message: `Cướp ${targetName} bất thành! Bị bắt quả tang, phạt -${fine.toLocaleString('vi-VN')} Xu và vào tù 3 phút.`
                });

            } catch (txErr) {
                await connection.rollback();
                throw txErr;
            }
        }

    } catch (err) {
        console.error('❌ [Robbery API] Lỗi POST /pvp:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi máy chủ khi trấn lột mục tiêu: ' + err.message
        });
    } finally {
        if (connection && typeof connection.release === 'function') {
            connection.release();
        }
    }
});

module.exports = router;
