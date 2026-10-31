const express = require('express');
const path = require('path');
const db = require('../config/db');
const { verifyGameSession } = require('../middleware/auth');
const { getConnection } = require(path.resolve(__dirname, '../../../modules/utils/database'));
const { consumeEnergy, readAndSyncEnergy } = require(path.resolve(__dirname, '../../../modules/utils/energySystem'));

const router = express.Router();

// Bộ nhớ RAM quản lý Cooldown làm việc theo PSID (60 giây)
const workCooldowns = new Map();
const WORK_COOLDOWN_MS = 60000;

// 22 Công việc trong modules/commands/economy/lamviec.js
const JOBS = [
    "đi bán vé số dạo",
    "làm phụ hồ",
    "chạy GrabBike",
    "đi bưng bê",
    "ngồi code dạo",
    "nhặt ve chai",
    "trông xe",
    "phát tờ rơi",
    "bán trà đá",
    "đi đòi nợ thuê",
    "làm shipper",
    "cọ toilet",
    "hát rong",
    "bán kem trộn",
    "cài Win dạo",
    "thông cống",
    "làm nhân viên kho",
    "phụ quán cà phê",
    "giao nước bình",
    "đứng quầy tiện lợi",
    "chạy bàn quán lẩu",
    "đóng gói hàng online"
];

// 19 Lý do tai nạn / xui xẻo trong modules/commands/economy/lamviec.js
const ACCIDENTS = [
    "đi bán vé số bị giật mất tập vé",
    "làm bồi bàn lỡ tay làm vỡ chồng bát đĩa",
    "đi chạy Grab vượt đèn đỏ bị công an bắt",
    "làm bảo vệ ngủ gật bị trộm dắt mất chiếc xe đạp",
    "đi ship hàng bị khách bom hàng",
    "ngồi code thuê lỡ tay xóa nhầm database khách hàng",
    "đi phụ hồ làm rơi viên gạch trúng chân cai thầu",
    "đi phát tờ rơi xả rác bừa bãi bị dân phòng phạt",
    "đang đi làm thì bị người yêu cũ trấn lột",
    "đi giao trà sữa bị đổ nguyên đơn, phải đền cả bill",
    "đi phụ bếp cắt nhầm bao tay của bếp trưởng nên bị phạt",
    "đi trực kho ngủ quên để chuột cắn rách thùng hàng",
    "đi chạy bàn bưng nhầm món cho bàn VIP bị bắt đền",
    "đi cài Win dạo quên backup, khách bắt bồi thường",
    "đi phát livestream bán hàng lỡ mồm nói sai giá rồi phải bù",
    "đi làm bảo trì quên khóa van nước làm ngập sàn",
    "đi sửa điện thoại lỡ tay làm nứt màn hình khách",
    "đi trông xe sơ suất để mất vé giữ xe của khách",
    "đi dọn kho lỡ làm rơi thùng hàng mới nhập"
];

/**
 * Helper kiểm tra cooldown làm việc
 */
function checkWorkCooldown(psid) {
    const key = String(psid).trim();
    const lastUse = workCooldowns.get(key);
    const now = Date.now();

    if (lastUse && (now - lastUse) < WORK_COOLDOWN_MS) {
        const timeLeft = Math.ceil((WORK_COOLDOWN_MS - (now - lastUse)) / 1000);
        return { allowed: false, timeLeft };
    }
    return { allowed: true, timeLeft: 0 };
}

/**
 * GET /api/rewards/overview
 * Tổng quan trạng thái phúc lợi (Điểm danh, Cooldown làm việc, Thể lực, Số dư)
 * Dùng cho Home Hero Banner xác định chấm đỏ thông báo
 */
router.get('/overview', verifyGameSession, async (req, res) => {
    try {
        const { psid, thread_id } = req.gameSession;
        const cleanPsid = String(psid).trim();
        const cleanThreadId = String(thread_id).trim();

        // 1. Truy vấn tài khoản
        const user = await db.get(
            'SELECT credits, last_checkin, vip_until, energy, max_energy FROM messenger_users WHERE thread_id = ? AND psid = ?',
            [cleanThreadId, cleanPsid]
        );

        if (!user) {
            return res.json({
                success: true,
                status: 'no_account',
                canCheckin: false,
                inWorkCooldown: false,
                workCooldownSeconds: 0,
                currentEnergy: 100,
                maxEnergy: 100,
                credits: 0,
                hasVIP: false,
                hasUnclaimedRewards: false
            });
        }

        // 2. Đồng bộ thể lực
        let energyInfo = { energy: user.energy || 100, maxEnergy: user.max_energy || 100 };
        let conn;
        try {
            conn = await getConnection();
            const synced = await readAndSyncEnergy(conn, cleanThreadId, cleanPsid);
            if (synced.ok) {
                energyInfo = { energy: synced.energy, maxEnergy: synced.maxEnergy };
            }
        } catch (_) {}
        finally {
            if (conn) conn.release();
        }

        // 3. Kiểm tra ngày điểm danh theo múi giờ Việt Nam (UTC+7)
        const now = new Date();
        const vnTime = new Date(now.getTime() + (7 * 60 * 60 * 1000));
        const todayStr = vnTime.toISOString().split('T')[0];

        let lastCheckinStr = "";
        if (user.last_checkin) {
            const lastDate = new Date(user.last_checkin);
            if (!isNaN(lastDate.getTime())) {
                const lastVnTime = new Date(lastDate.getTime() + (7 * 60 * 60 * 1000));
                lastCheckinStr = lastVnTime.toISOString().split('T')[0];
            } else {
                lastCheckinStr = String(user.last_checkin).trim();
            }
        }
        const canCheckin = lastCheckinStr !== todayStr;

        // 4. Kiểm tra Cooldown làm việc
        const cooldown = checkWorkCooldown(cleanPsid);
        const inWorkCooldown = !cooldown.allowed;

        // 5. Kiểm tra VIP
        const hasVIP = !!(user.vip_until && new Date(user.vip_until) > now);

        // Chấm đỏ thông báo nhấp nháy nếu chưa điểm danh HOẶC ca làm việc đã hồi xong cooldown (và đủ thể lực >= 15)
        const hasUnclaimedRewards = canCheckin || (!inWorkCooldown && energyInfo.energy >= 15);

        return res.json({
            success: true,
            canCheckin,
            lastCheckin: user.last_checkin,
            todayStr,
            workCooldownSeconds: cooldown.timeLeft,
            inWorkCooldown,
            currentEnergy: energyInfo.energy,
            maxEnergy: energyInfo.maxEnergy,
            credits: Number(user.credits || 0),
            hasVIP,
            hasUnclaimedRewards
        });

    } catch (err) {
        console.error('❌ [Rewards Overview Error]:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi tải tổng quan phúc lợi: ' + err.message
        });
    }
});

/**
 * POST /api/rewards/checkin
 * Thực hiện điểm danh hàng ngày nhận xu
 */
router.post('/checkin', verifyGameSession, async (req, res) => {
    try {
        const { psid, thread_id } = req.gameSession;
        const cleanPsid = String(psid).trim();
        const cleanThreadId = String(thread_id).trim();

        // 1. Truy vấn tài khoản
        const user = await db.get(
            'SELECT credits, last_checkin, vip_until, name FROM messenger_users WHERE thread_id = ? AND psid = ?',
            [cleanThreadId, cleanPsid]
        );

        if (!user) {
            return res.status(404).json({
                success: false,
                status: 'no_account',
                message: 'Chưa có tài khoản tại nhóm này'
            });
        }

        // 2. Kiểm tra ngày điểm danh (UTC+7)
        const now = new Date();
        const vnTime = new Date(now.getTime() + (7 * 60 * 60 * 1000));
        const todayStr = vnTime.toISOString().split('T')[0];

        let lastCheckinStr = "";
        if (user.last_checkin) {
            const lastDate = new Date(user.last_checkin);
            if (!isNaN(lastDate.getTime())) {
                const lastVnTime = new Date(lastDate.getTime() + (7 * 60 * 60 * 1000));
                lastCheckinStr = lastVnTime.toISOString().split('T')[0];
            } else {
                lastCheckinStr = String(user.last_checkin).trim();
            }
        }

        if (lastCheckinStr === todayStr) {
            return res.json({
                success: false,
                status: 'already_checked_in',
                message: 'Hôm nay bạn đã điểm danh ở nhóm này rồi! Hẹn gặp lại vào ngày mai.'
            });
        }

        // 3. Tính toán thưởng (10k -> 50k, VIP x2)
        const hasVIP = !!(user.vip_until && new Date(user.vip_until) > now);
        let baseReward = Math.floor(Math.random() * (50000 - 10000 + 1)) + 10000;
        let finalReward = hasVIP ? baseReward * 2 : baseReward;

        const currentCredits = Number(user.credits || 0);
        const newBalance = currentCredits + finalReward;

        // 4. Cập nhật DB
        await db.run(
            'UPDATE messenger_users SET credits = credits + ?, last_checkin = ? WHERE thread_id = ? AND psid = ?',
            [finalReward, todayStr, cleanThreadId, cleanPsid]
        );

        return res.json({
            success: true,
            status: 'success',
            reward: finalReward,
            baseReward,
            hasVIP,
            newBalance,
            message: `Điểm danh thành công! Bạn nhận được +${finalReward.toLocaleString('vi-VN')} Xu${hasVIP ? ' (Đã nhân đôi x2 VIP)' : ''}.`
        });

    } catch (err) {
        console.error('❌ [Checkin Error]:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi thực hiện điểm danh: ' + err.message
        });
    }
});

/**
 * GET /api/rewards/work/status
 * Lấy trạng thái thể lực, cooldown, buff VIP & găng tay hiện tại
 */
router.get('/work/status', verifyGameSession, async (req, res) => {
    try {
        const { psid, thread_id } = req.gameSession;
        const cleanPsid = String(psid).trim();
        const cleanThreadId = String(thread_id).trim();

        // 1. Kiểm tra tài khoản
        const user = await db.get(
            'SELECT credits, vip_until, energy, max_energy FROM messenger_users WHERE thread_id = ? AND psid = ?',
            [cleanThreadId, cleanPsid]
        );

        if (!user) {
            return res.json({
                success: true,
                status: 'no_account',
                message: 'Chưa có tài khoản tại nhóm này'
            });
        }

        // 2. Đồng bộ thể lực
        let energyInfo = { energy: user.energy || 100, maxEnergy: user.max_energy || 100 };
        let conn;
        try {
            conn = await getConnection();
            const synced = await readAndSyncEnergy(conn, cleanThreadId, cleanPsid);
            if (synced.ok) {
                energyInfo = { energy: synced.energy, maxEnergy: synced.maxEnergy };
            }
        } catch (_) {}
        finally {
            if (conn) conn.release();
        }

        // 3. Kiểm tra Cooldown
        const cooldown = checkWorkCooldown(cleanPsid);

        // 4. Kiểm tra VIP
        const now = new Date();
        const hasVIP = !!(user.vip_until && new Date(user.vip_until) > now);

        // 5. Kiểm tra Găng tay (active_effects)
        const workGlove = await db.get(
            'SELECT effect_value, uses_left FROM active_effects WHERE psid = ? AND effect_type = "work_bonus" AND uses_left > 0',
            [cleanPsid]
        );

        return res.json({
            success: true,
            status: 'ready',
            energy: energyInfo.energy,
            maxEnergy: energyInfo.maxEnergy,
            hasVIP,
            inCooldown: !cooldown.allowed,
            timeLeft: cooldown.timeLeft,
            hasWorkGlove: !!workGlove,
            gloveBonusPercent: workGlove ? Number(workGlove.effect_value || 0) : 0,
            gloveUsesLeft: workGlove ? Number(workGlove.uses_left || 0) : 0
        });

    } catch (err) {
        console.error('❌ [Work Status Error]:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi tải trạng thái làm việc: ' + err.message
        });
    }
});

/**
 * POST /api/rewards/work
 * Thực hiện ca làm việc kiếm tiền (Chuẩn 1:1 theo lamviec.js)
 */
router.post('/work', verifyGameSession, async (req, res) => {
    try {
        const { psid, thread_id } = req.gameSession;
        const cleanPsid = String(psid).trim();
        const cleanThreadId = String(thread_id).trim();

        // =================================================================
        // TRƯỜNG HỢP 1: KIỂM TRA TÀI KHOẢN TRONG THREAD NÀY
        // =================================================================
        const userRow = await db.get(
            'SELECT credits, vip_until FROM messenger_users WHERE thread_id = ? AND psid = ?',
            [cleanThreadId, cleanPsid]
        );

        if (!userRow) {
            return res.json({
                success: false,
                status: 'no_account',
                message: 'Chưa có tài khoản tại nhóm này. Vui lòng vào nhóm chat tương tác trước!'
            });
        }

        // =================================================================
        // TRƯỜNG HỢP 2: KIỂM TRA COOLDOWN (60 GIÂY)
        // =================================================================
        const cooldown = checkWorkCooldown(cleanPsid);
        if (!cooldown.allowed) {
            return res.json({
                success: false,
                status: 'cooldown',
                timeLeft: cooldown.timeLeft,
                message: `Nghỉ mệt đi đại ca! Chờ ${cooldown.timeLeft}s nữa hãy làm tiếp.`
            });
        }

        // =================================================================
        // TRƯỜNG HỢP 3: TRỪ THỂ LỰC (TIÊU HAO 15 THỂ LỰC)
        // =================================================================
        let conn;
        let energyUse;
        try {
            conn = await getConnection();
            energyUse = await consumeEnergy(conn, cleanThreadId, cleanPsid, 15);
        } catch (err) {
            console.error('❌ [Consume Energy Error]:', err);
            return res.status(500).json({
                success: false,
                message: 'Không thể kiểm tra thể lực lúc này.'
            });
        } finally {
            if (conn) conn.release();
        }

        if (!energyUse || !energyUse.ok) {
            return res.json({
                success: false,
                status: 'out_of_energy',
                currentEnergy: energyUse?.energy ?? 0,
                maxEnergy: energyUse?.maxEnergy ?? 100,
                waitSeconds: energyUse?.waitSeconds ?? 0,
                message: energyUse?.message || 'Không đủ 15 thể lực để làm việc!'
            });
        }

        // Ghi nhận cooldown 60 giây ngay khi thể lực đã trừ thành công
        workCooldowns.set(cleanPsid, Date.now());

        const currentBalance = Math.max(0, parseInt(userRow.credits, 10) || 0);

        // =================================================================
        // TRƯỜNG HỢP 4: KIỂM TRA VIP & GĂNG TAY
        // =================================================================
        const now = new Date();
        const hasVIP = !!(userRow.vip_until && new Date(userRow.vip_until) > now);

        // Truy vấn găng tay làm việc trong active_effects
        const workGlove = await db.get(
            'SELECT id, effect_value, uses_left FROM active_effects WHERE psid = ? AND effect_type = "work_bonus" AND uses_left > 0',
            [cleanPsid]
        );
        const hasWorkGlove = !!workGlove;
        const gloveBonusPercent = hasWorkGlove ? Number(workGlove.effect_value || 0) : 0;

        // Tỷ lệ thất bại: 20% (VIP giảm còn 10%)
        const failRate = hasVIP ? 0.1 : 0.2;
        const isFail = Math.random() < failRate;

        // =================================================================
        // TRƯỜNG HỢP 5: THẤT BẠI / XUI XẺO (MẤT TIỀN PHẠT)
        // =================================================================
        if (isFail) {
            const reason = ACCIDENTS[Math.floor(Math.random() * ACCIDENTS.length)];
            // Phạt ngẫu nhiên từ 10k đến 50k
            const rawLostMoney = Math.floor(Math.random() * (50000 - 10000 + 1)) + 10000;
            // Chặn âm tiền khi số dư ít
            const lostMoney = Math.min(rawLostMoney, currentBalance);
            const newBalance = currentBalance - lostMoney;

            // Trừ tiền phạt trong DB
            await db.run(
                'UPDATE messenger_users SET credits = credits - ? WHERE thread_id = ? AND psid = ?',
                [lostMoney, cleanThreadId, cleanPsid]
            );

            return res.json({
                success: true,
                status: 'fail',
                reason,
                lostMoney,
                newBalance,
                energy: energyUse.energy,
                maxEnergy: energyUse.maxEnergy,
                message: `⚠️ XUI XẺO! Bạn ${reason}. Bị phạt: -${lostMoney.toLocaleString('vi-VN')} Xu.`
            });
        }

        // =================================================================
        // TRƯỜNG HỢP 6: THÀNH CÔNG / NHẬN LƯƠNG
        // =================================================================
        const jobName = JOBS[Math.floor(Math.random() * JOBS.length)];

        // Lương cơ bản: 10,000 -> 100,000 Xu
        const baseSalary = Math.floor(Math.random() * (100000 - 10000 + 1)) + 10000;
        let salary = baseSalary;

        // Bonus Găng tay: Tăng theo % effect_value (thường là +50%)
        let gloveBonusAmount = 0;
        if (hasWorkGlove) {
            gloveBonusAmount = Math.floor(baseSalary * (gloveBonusPercent / 100));
            salary += gloveBonusAmount;
        }

        // Bonus VIP: Tăng thêm 50%
        let vipBonusAmount = 0;
        if (hasVIP) {
            vipBonusAmount = Math.floor(baseSalary * 0.5);
            salary += vipBonusAmount;
        }

        // Thưởng tăng ca (Overtime): 12% tỷ lệ nổ thêm 20% ~ 50% lương
        let overtimeBonus = 0;
        const gotOvertime = Math.random() < 0.12;
        if (gotOvertime) {
            const overtimeRate = Math.random() * (0.5 - 0.2) + 0.2;
            overtimeBonus = Math.floor(salary * overtimeRate);
            salary += overtimeBonus;
        }

        // Cập nhật DB Atomic trong Transaction
        const finalSalary = salary;
        const newBalance = currentBalance + finalSalary;

        await db.run('BEGIN IMMEDIATE');
        try {
            // Trừ 1 lượt dùng găng tay nếu có
            if (hasWorkGlove) {
                await db.run(
                    'UPDATE active_effects SET uses_left = uses_left - 1 WHERE id = ?',
                    [workGlove.id]
                );
                await db.run(
                    'DELETE FROM active_effects WHERE uses_left <= 0'
                );
            }

            // Cộng lương vào ví
            await db.run(
                'UPDATE messenger_users SET credits = credits + ? WHERE thread_id = ? AND psid = ?',
                [finalSalary, cleanThreadId, cleanPsid]
            );

            await db.run('COMMIT');
        } catch (txErr) {
            await db.run('ROLLBACK');
            throw txErr;
        }

        return res.json({
            success: true,
            status: 'success',
            jobName,
            salary: finalSalary,
            baseSalary,
            hasVIP,
            vipBonusAmount,
            hasWorkGlove,
            gloveBonusPercent,
            gloveBonusAmount,
            gotOvertime,
            overtimeBonus,
            newBalance,
            energy: energyUse.energy,
            maxEnergy: energyUse.maxEnergy,
            message: `🛠️ THÀNH CÔNG! Bạn đã ${jobName} chăm chỉ và nhận được +${finalSalary.toLocaleString('vi-VN')} Xu!`
        });

    } catch (err) {
        console.error('❌ [Work Execution Error]:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi máy chủ khi làm việc: ' + err.message
        });
    }
});

module.exports = router;
