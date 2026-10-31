const path = require('path');
const db = require('../config/db');

// ID Quỹ Boss (Nhà Cái mặc định trong hệ thống bot-mess)
const BOSS_ID = '100037351338722';
const TAX_RATE = 0.05; // Thuế sàn 5% trên lợi nhuận thắng

// Async Mutex Queue để serialize toàn bộ write transactions, chống Race Condition 100%
let txLock = Promise.resolve();

/**
 * Thực thi transaction an toàn tuần tự với BEGIN IMMEDIATE
 */
async function runTransaction(fn) {
    const previous = txLock;
    let release;
    txLock = new Promise(resolve => { release = resolve; });
    await previous;

    try {
        await db.run('BEGIN IMMEDIATE;');
        const result = await fn();
        await db.run('COMMIT;');
        return result;
    } catch (err) {
        try {
            await db.run('ROLLBACK;');
        } catch (_) {}
        throw err;
    } finally {
        release();
    }
}

/**
 * Tính toán trạng thái thể lực (Energy) thời gian thực đồng bộ với energySystem.js
 */
function computeEnergyState(user) {
    if (!user) return { energy: 100, maxEnergy: 100, hasVip: false };
    const nowDate = new Date();
    const hasVip = !!(user.vip_until && new Date(user.vip_until) > nowDate);
    const maxEnergy = hasVip ? 150 : (Number(user.max_energy) || 100);
    const regenPerSec = hasVip ? 1.5 / 60 : 1 / 60;

    let energy = Number(user.energy);
    if (!Number.isFinite(energy)) energy = maxEnergy;
    energy = Math.max(0, Math.min(Math.floor(energy), maxEnergy));

    if (energy >= maxEnergy) {
        return { energy: maxEnergy, maxEnergy, hasVip };
    }

    let lastUpdateMs = Date.now();
    if (user.last_energy_update_unix) {
        lastUpdateMs = Math.floor(Number(user.last_energy_update_unix) * 1000);
    } else if (user.last_energy_update) {
        lastUpdateMs = new Date(user.last_energy_update).getTime();
    }

    const elapsedMs = Math.max(0, Date.now() - lastUpdateMs);
    const recovered = Math.floor((elapsedMs / 1000) * regenPerSec);

    if (recovered > 0) {
        energy = Math.min(maxEnergy, energy + recovered);
    }

    return { energy, maxEnergy, hasVip };
}

/**
 * Lấy hồ sơ tài khoản và số dư theo composite key (psid, thread_id)
 * Tự động tạo hồ sơ mặc định nếu chưa từng tham gia thread này
 */
async function getUserProfile(psid, thread_id) {
    const cleanPsid = String(psid).trim();
    const cleanThreadId = String(thread_id).trim();

    let user = await db.get(
        `SELECT u.psid, u.thread_id, u.name, u.credits, u.level, u.current_exp, u.total_exp,
                u.energy, u.max_energy, u.vip_until, u.last_energy_update, u.last_energy_update_unix,
                COALESCE(NULLIF(t.thread_name, ''), NULLIF(g.thread_name, ''), '') AS cached_thread_name
         FROM messenger_users u
         LEFT JOIN thread_info_cache t ON u.thread_id = t.thread_id
         LEFT JOIN (SELECT thread_id, thread_name FROM account_joined_groups WHERE thread_name IS NOT NULL AND thread_name != '' GROUP BY thread_id) g ON u.thread_id = g.thread_id
         WHERE u.psid = ? AND u.thread_id = ?`,
        [cleanPsid, cleanThreadId]
    );

    if (!user) {
        // Lấy tên người dùng từ thread khác nếu có
        const existingNameRow = await db.get(
            'SELECT name FROM messenger_users WHERE psid = ? AND name IS NOT NULL ORDER BY id DESC LIMIT 1',
            [cleanPsid]
        );
        const defaultName = existingNameRow?.name || 'Chiến Binh';

        await db.run(
            `INSERT INTO messenger_users (thread_id, psid, name, credits, level, current_exp, total_exp, energy, max_energy)
             VALUES (?, ?, ?, 10000, 1, 0, 0, 100, 100)`,
            [cleanThreadId, cleanPsid, defaultName]
        );

        user = await db.get(
            `SELECT u.psid, u.thread_id, u.name, u.credits, u.level, u.current_exp, u.total_exp,
                    u.energy, u.max_energy, u.vip_until, u.last_energy_update, u.last_energy_update_unix
             FROM messenger_users u
             WHERE u.psid = ? AND u.thread_id = ?`,
            [cleanPsid, cleanThreadId]
        );
    }

    const energyInfo = computeEnergyState(user);
    const serverName = user.cached_thread_name?.trim() || `Box #${cleanThreadId.slice(-6)}`;

    return {
        psid: user.psid,
        thread_id: user.thread_id,
        server_name: serverName,
        name: user.name || 'Chiến Binh',
        credits: Number(user.credits || 0),
        level: Number(user.level || 1),
        current_exp: Number(user.current_exp || 0),
        total_exp: Number(user.total_exp || 0),
        energy: energyInfo.energy,
        max_energy: energyInfo.maxEnergy,
        has_vip: energyInfo.hasVip,
        vip_until: user.vip_until || null
    };
}

/**
 * Lấy số dư credits hiện tại của người chơi
 */
async function getBalance(psid, thread_id) {
    const cleanPsid = String(psid).trim();
    const cleanThreadId = String(thread_id).trim();

    const row = await db.get(
        'SELECT credits FROM messenger_users WHERE psid = ? AND thread_id = ?',
        [cleanPsid, cleanThreadId]
    );

    if (!row) {
        return 10000; // Mặc định 10,000 xu nếu mới
    }
    return Number(row.credits || 0);
}

/**
 * Quyết toán cược (Settle Bet) Atomic trong 1 Transaction duy nhất
 * - Chống Race Condition: Kiểm tra số dư và cập nhật ngay trong transaction
 * - Tính thuế 5% trên lợi nhuận thắng
 * - Cập nhật đồng thời Quỹ Nhà Cái (Boss ID) trong cùng thread
 */
async function settleBet({ psid, thread_id, betAmount, grossPayout = 0, winProfit = 0, gameName = 'unknown' }) {
    const cleanPsid = String(psid).trim();
    const cleanThreadId = String(thread_id).trim();
    const cleanBetAmount = Math.max(0, Math.floor(Number(betAmount) || 0));
    const cleanGrossPayout = Math.max(0, Math.floor(Number(grossPayout) || 0));
    const cleanWinProfit = Math.max(0, Math.floor(Number(winProfit) || 0));

    // Tính thuế sàn 5% trên lợi nhuận
    const taxAmount = cleanWinProfit > 0 ? Math.floor(cleanWinProfit * TAX_RATE) : 0;
    // Số tiền thực nhận sau thuế
    const netPayout = Math.max(0, cleanGrossPayout - taxAmount);
    // Biến động số dư của người chơi (delta = tiền nhận - tiền cược)
    const delta = netPayout - cleanBetAmount;

    // Biến động số dư của Boss nhà cái (lời của người chơi = lỗ của nhà cái và ngược lại)
    const bossDelta = cleanBetAmount - netPayout;

    return await runTransaction(async () => {
        // 1. Kiểm tra số dư người chơi
        let userRow = await db.get(
            'SELECT credits, name FROM messenger_users WHERE psid = ? AND thread_id = ?',
            [cleanPsid, cleanThreadId]
        );

        if (!userRow) {
            await db.run(
                `INSERT INTO messenger_users (thread_id, psid, name, credits, level, energy, max_energy)
                 VALUES (?, ?, 'Chiến Binh', 10000, 1, 100, 100)`,
                [cleanThreadId, cleanPsid]
            );
            userRow = { credits: 10000, name: 'Chiến Binh' };
        }

        const currentCredits = Number(userRow.credits || 0);
        if (currentCredits < cleanBetAmount) {
            const err = new Error(`Số dư không đủ để đặt cược! Hiện có: ${currentCredits.toLocaleString('vi-VN')} xu, cần: ${cleanBetAmount.toLocaleString('vi-VN')} xu.`);
            err.code = 'INSUFFICIENT_BALANCE';
            err.currentBalance = currentCredits;
            throw err;
        }

        // 2. Cập nhật số dư người chơi
        await db.run(
            'UPDATE messenger_users SET credits = credits + ? WHERE psid = ? AND thread_id = ?',
            [delta, cleanPsid, cleanThreadId]
        );

        // Tăng số ván đã chơi nếu cược >= 50k
        if (cleanBetAmount >= 50000) {
            await db.run(
                'UPDATE messenger_users SET games_played = COALESCE(games_played, 0) + 1 WHERE psid = ? AND thread_id = ?',
                [cleanPsid, cleanThreadId]
            );
        }

        // 3. Cập nhật Quỹ Boss Nhà Cái trong Thread này
        const bossRow = await db.get(
            'SELECT credits FROM messenger_users WHERE psid = ? AND thread_id = ?',
            [BOSS_ID, cleanThreadId]
        );

        if (!bossRow) {
            const initialBossMoney = 1000000000 + bossDelta;
            await db.run(
                'INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, ?, ?)',
                [cleanThreadId, BOSS_ID, 'BOSS NHÀ CÁI', initialBossMoney]
            );
        } else {
            await db.run(
                'UPDATE messenger_users SET credits = credits + ? WHERE psid = ? AND thread_id = ?',
                [bossDelta, BOSS_ID, cleanThreadId]
            );
        }

        // 4. Lấy số dư mới sau khi cập nhật
        const updatedUser = await db.get(
            'SELECT credits FROM messenger_users WHERE psid = ? AND thread_id = ?',
            [cleanPsid, cleanThreadId]
        );

        return {
            success: true,
            oldBalance: currentCredits,
            newBalance: Number(updatedUser.credits || 0),
            betAmount: cleanBetAmount,
            grossPayout: cleanGrossPayout,
            winProfit: cleanWinProfit,
            taxAmount,
            netPayout,
            delta,
            bossDelta,
            gameName
        };
    });
}

/**
 * Trừ tiền cược tức thì khi người chơi vào tiền trong phòng Tài Xỉu
 */
async function deductBet({ psid, thread_id, betAmount }) {
    const cleanPsid = String(psid).trim();
    const cleanThreadId = String(thread_id).trim();
    const cleanBetAmount = Math.max(0, Math.floor(Number(betAmount) || 0));

    return await runTransaction(async () => {
        let userRow = await db.get(
            'SELECT credits, name FROM messenger_users WHERE psid = ? AND thread_id = ?',
            [cleanPsid, cleanThreadId]
        );

        if (!userRow) {
            await db.run(
                `INSERT INTO messenger_users (thread_id, psid, name, credits, level, energy, max_energy)
                 VALUES (?, ?, 'Chiến Binh', 10000, 1, 100, 100)`,
                [cleanThreadId, cleanPsid]
            );
            userRow = { credits: 10000, name: 'Chiến Binh' };
        }

        const currentCredits = Number(userRow.credits || 0);
        if (currentCredits < cleanBetAmount) {
            const err = new Error(`Số dư không đủ! Hiện có: ${currentCredits.toLocaleString('vi-VN')} xu, cần: ${cleanBetAmount.toLocaleString('vi-VN')} xu.`);
            err.code = 'INSUFFICIENT_BALANCE';
            err.currentBalance = currentCredits;
            throw err;
        }

        await db.run(
            'UPDATE messenger_users SET credits = credits - ? WHERE psid = ? AND thread_id = ?',
            [cleanBetAmount, cleanPsid, cleanThreadId]
        );

        if (cleanBetAmount >= 50000) {
            await db.run(
                'UPDATE messenger_users SET games_played = COALESCE(games_played, 0) + 1 WHERE psid = ? AND thread_id = ?',
                [cleanPsid, cleanThreadId]
            );
        }

        const updatedUser = await db.get(
            'SELECT credits FROM messenger_users WHERE psid = ? AND thread_id = ?',
            [cleanPsid, cleanThreadId]
        );

        return {
            success: true,
            oldBalance: currentCredits,
            newBalance: Number(updatedUser.credits || 0),
            betAmount: cleanBetAmount
        };
    });
}

/**
 * Trả thưởng cho người chơi thắng cược và cập nhật Quỹ Boss
 */
async function creditPayout({ psid, thread_id, betAmount, grossPayout, winProfit }) {
    const cleanPsid = String(psid).trim();
    const cleanThreadId = String(thread_id).trim();
    const cleanBetAmount = Math.max(0, Math.floor(Number(betAmount) || 0));
    const cleanGrossPayout = Math.max(0, Math.floor(Number(grossPayout) || 0));
    const cleanWinProfit = Math.max(0, Math.floor(Number(winProfit) || 0));

    const taxAmount = cleanWinProfit > 0 ? Math.floor(cleanWinProfit * TAX_RATE) : 0;
    const netPayout = Math.max(0, cleanGrossPayout - taxAmount);
    const bossDelta = cleanBetAmount - netPayout;

    return await runTransaction(async () => {
        if (netPayout > 0) {
            await db.run(
                'UPDATE messenger_users SET credits = credits + ? WHERE psid = ? AND thread_id = ?',
                [netPayout, cleanPsid, cleanThreadId]
            );
        }

        // Cập nhật Boss
        const bossRow = await db.get(
            'SELECT credits FROM messenger_users WHERE psid = ? AND thread_id = ?',
            [BOSS_ID, cleanThreadId]
        );

        if (!bossRow) {
            await db.run(
                'INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, ?, ?)',
                [cleanThreadId, BOSS_ID, 'BOSS NHÀ CÁI', 1000000000 + bossDelta]
            );
        } else {
            await db.run(
                'UPDATE messenger_users SET credits = credits + ? WHERE psid = ? AND thread_id = ?',
                [bossDelta, BOSS_ID, cleanThreadId]
            );
        }

        const updatedUser = await db.get(
            'SELECT credits FROM messenger_users WHERE psid = ? AND thread_id = ?',
            [cleanPsid, cleanThreadId]
        );

        return {
            success: true,
            newBalance: Number(updatedUser?.credits || 0),
            netPayout,
            taxAmount,
            winProfit: cleanWinProfit,
            bossDelta
        };
    });
}

module.exports = {
    BOSS_ID,
    TAX_RATE,
    getUserProfile,
    getBalance,
    settleBet,
    deductBet,
    creditPayout,
    computeEnergyState,
    runTransaction
};
