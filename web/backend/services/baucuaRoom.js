const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const economy = require('./economy');

const HISTORY_FILE = path.resolve(__dirname, '../../../cache/baucua_history.json');
const MAX_HISTORY_PER_THREAD = 30;
const MAX_CHAT_BUFFER = 40;

const MASCOTS = [
    { key: 'bau', name: 'Bầu', icon: '🍐' },
    { key: 'cua', name: 'Cua', icon: '🦀' },
    { key: 'tom', name: 'Tôm', icon: '🦐' },
    { key: 'ca', name: 'Cá', icon: '🐟' },
    { key: 'ga', name: 'Gà', icon: '🐓' },
    { key: 'nai', name: 'Nai', icon: '🦌' }
];

const MASCOT_KEYS = MASCOTS.map(m => m.key);

// Bộ nhớ RAM quản lý các phòng cược Bầu Cua theo từng Thread ID
const rooms = {};
let baucuaHistoryCache = null;
let baucuaWriteChain = Promise.resolve();

function loadHistoryStore() {
    if (baucuaHistoryCache) return baucuaHistoryCache;
    try {
        if (fs.existsSync(HISTORY_FILE)) {
            baucuaHistoryCache = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8') || '{}');
            return baucuaHistoryCache;
        }
    } catch (_) {}
    baucuaHistoryCache = {};
    return baucuaHistoryCache;
}

/**
 * Lưu lịch sử các kỳ Bầu Cua vào RAM và ghi bất đồng bộ xuống file JSON
 */
function recordHistory(threadID, entry) {
    try {
        const store = loadHistoryStore();
        const key = String(threadID);
        if (!Array.isArray(store[key])) {
            store[key] = [];
        }

        store[key].push(entry);
        if (store[key].length > MAX_HISTORY_PER_THREAD) {
            store[key] = store[key].slice(-MAX_HISTORY_PER_THREAD);
        }

        const serialized = JSON.stringify(store, null, 2);
        baucuaWriteChain = baucuaWriteChain.then(async () => {
            await fs.promises.mkdir(path.dirname(HISTORY_FILE), { recursive: true });
            await fs.promises.writeFile(HISTORY_FILE, serialized, 'utf8');
        }).catch((err) => {
            console.error('[BauCua Room] Không thể ghi file lịch sử:', err.message);
        });
    } catch (err) {
        console.error('[BauCua Room] Không thể ghi file lịch sử:', err.message);
    }
}

/**
 * Lấy lịch sử các kỳ Bầu Cua từ RAM cache
 */
function getHistory(threadID, limit = 20) {
    try {
        const store = loadHistoryStore();
        const history = Array.isArray(store[String(threadID)]) ? store[String(threadID)] : [];
        return history.slice(-limit);
    } catch (_) {
        return [];
    }
}

function ensureRoomTimer(room) {
    if (!room.timer) {
        room.timer = setInterval(() => {
            handleRoomTick(room);
        }, 1000);
        if (typeof room.timer.unref === 'function') room.timer.unref();
    }
}

/**
 * Khởi tạo hoặc lấy phòng Bầu Cua theo thread_id
 */
function getOrCreateRoom(threadID) {
    const cleanThreadId = String(threadID).trim();
    if (rooms[cleanThreadId]) {
        return rooms[cleanThreadId];
    }

    const room = {
        threadID: cleanThreadId,
        sessionID: Date.now().toString().slice(-6),
        phase: 'WAITING_BETS', // 'WAITING_BETS' (45s) | 'ROLLING' (5s) | 'SHOW_RESULT' (7s)
        timeLeft: 45,
        bets: [], // [ { id, psid, name, hasVip, bets: { bau: 10000 }, totalBet, createdAt } ]
        totalPerMascot: { bau: 0, cua: 0, tom: 0, ca: 0, ga: 0, nai: 0 },
        dice_indices: [0, 1, 2], // 3 chỉ số linh vật 0-5
        dice_keys: ['bau', 'cua', 'tom'],
        dice_icons: ['🍐', '🦀', '🦐'],
        isResolving: false,
        lastRoundResult: null,
        chatBuffer: [
            {
                id: 'sys_' + Date.now(),
                isSystem: true,
                message: 'Chào mừng các bạn đến với Sới Bầu Cua Tôm Cá DarkWin Live!',
                createdAt: Date.now()
            }
        ],
        clients: new Set(),
        timer: null
    };

    ensureRoomTimer(room);
    rooms[cleanThreadId] = room;
    return room;
}

/**
 * Broadcast tin nhắn SSE tới toàn bộ clients trong phòng
 */
function broadcast(room, eventName, data) {
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const clientRes of room.clients) {
        try {
            clientRes.write(payload);
        } catch (_) {
            room.clients.delete(clientRes);
        }
    }
}

/**
 * Xử lý từng nhịp giây (Tick) của phòng Bầu Cua
 */
async function handleRoomTick(room) {
    room.timeLeft = Math.max(0, room.timeLeft - 1);

    // 1. Pha Đang Nhận Cược (WAITING_BETS)
    if (room.phase === 'WAITING_BETS') {
        broadcast(room, 'tick', {
            phase: room.phase,
            timeLeft: room.timeLeft,
            sessionID: room.sessionID,
            totalPerMascot: room.totalPerMascot,
            betCount: room.bets.length
        });

        if (room.timeLeft <= 0) {
            // Chuyển sang pha Lắc Bầu Cua (ROLLING)
            room.phase = 'ROLLING';
            room.timeLeft = 5;

            broadcast(room, 'rolling', {
                sessionID: room.sessionID,
                phase: 'ROLLING',
                timeLeft: 5,
                totalPerMascot: room.totalPerMascot
            });
        }
        return;
    }

    // 2. Pha Lắc Bát Đĩa (ROLLING)
    if (room.phase === 'ROLLING') {
        if (room.isResolving) return;
        broadcast(room, 'tick', {
            phase: room.phase,
            timeLeft: room.timeLeft,
            sessionID: room.sessionID
        });

        if (room.timeLeft <= 0) {
            // Quyết toán kết quả & trả thưởng (có cờ chống gọi đúp khi DB bận > 1s)
            room.isResolving = true;
            try {
                await resolveRound(room);
            } finally {
                room.isResolving = false;
            }
        }
        return;
    }

    // 3. Pha Hiển Thị Kết Quả & Trả Thưởng (SHOW_RESULT)
    if (room.phase === 'SHOW_RESULT') {
        broadcast(room, 'tick', {
            phase: room.phase,
            timeLeft: room.timeLeft,
            sessionID: room.sessionID,
            lastResult: room.lastRoundResult
        });

        if (room.timeLeft <= 0) {
            // Khởi động phiên mới
            room.phase = 'WAITING_BETS';
            room.timeLeft = 45;
            room.sessionID = Date.now().toString().slice(-6);
            room.bets = [];
            room.totalPerMascot = { bau: 0, cua: 0, tom: 0, ca: 0, ga: 0, nai: 0 };

            if (room.clients.size === 0) {
                clearInterval(room.timer);
                room.timer = null;
                return;
            }

            broadcast(room, 'new_round', {
                sessionID: room.sessionID,
                phase: 'WAITING_BETS',
                timeLeft: 45,
                history: getHistory(room.threadID, 20)
            });
        }
    }
}

/**
 * Mở bát, tính toán kết quả và quyết toán thưởng cho toàn bộ người chơi trong phiên
 */
async function resolveRound(room) {
    // 1. Tung 3 linh vật ngẫu nhiên (0 - 5)
    const idx1 = crypto.randomInt(0, 6);
    const idx2 = crypto.randomInt(0, 6);
    const idx3 = crypto.randomInt(0, 6);

    const m1 = MASCOTS[idx1];
    const m2 = MASCOTS[idx2];
    const m3 = MASCOTS[idx3];

    const rolledKeys = [m1.key, m2.key, m3.key];
    const rolledIcons = [m1.icon, m2.icon, m3.icon];

    room.dice_indices = [idx1, idx2, idx3];
    room.dice_keys = rolledKeys;
    room.dice_icons = rolledIcons;

    // Đếm số lần xuất hiện của mỗi linh vật trong 3 xúc xắc
    const mascotCounts = {};
    for (const key of MASCOT_KEYS) {
        mascotCounts[key] = 0;
    }
    for (const key of rolledKeys) {
        mascotCounts[key] = (mascotCounts[key] || 0) + 1;
    }

    const winners = [];
    const losers = [];

    // 2. Quyết toán từng người chơi trong danh sách cược
    for (const b of room.bets) {
        let totalWinProfit = 0;
        let totalGrossPayout = 0;
        let isAnyWin = false;
        const details = [];

        for (const [key, betAmt] of Object.entries(b.bets)) {
            const count = mascotCounts[key] || 0;
            const mascotObj = MASCOTS.find(m => m.key === key);

            if (count > 0) {
                // Thắng: Nhận lại vốn + (tiền cược * số lần xuất hiện)
                const winProfit = betAmt * count;
                const gross = betAmt + winProfit;
                totalGrossPayout += gross;
                totalWinProfit += winProfit;
                isAnyWin = true;

                details.push({
                    mascot: key,
                    name: mascotObj?.name || key,
                    icon: mascotObj?.icon || '',
                    amount: betAmt,
                    match_count: count,
                    is_win: true,
                    win_profit: winProfit
                });
            } else {
                details.push({
                    mascot: key,
                    name: mascotObj?.name || key,
                    icon: mascotObj?.icon || '',
                    amount: betAmt,
                    match_count: 0,
                    is_win: false,
                    win_profit: 0
                });
            }
        }

        try {
            if (isAnyWin) {
                // Người chơi có ít nhất 1 cửa thắng
                const payoutResult = await economy.creditPayout({
                    psid: b.psid,
                    thread_id: room.threadID,
                    betAmount: b.totalBet,
                    grossPayout: totalGrossPayout,
                    winProfit: totalWinProfit
                });

                winners.push({
                    psid: b.psid,
                    name: b.name,
                    totalBet: b.totalBet,
                    grossPayout: totalGrossPayout,
                    winProfit: totalWinProfit,
                    taxAmount: payoutResult.taxAmount,
                    netPayout: payoutResult.netPayout,
                    newBalance: payoutResult.newBalance,
                    details
                });
            } else {
                // Thua toàn bộ: ghi nhận tiền vào quỹ Boss
                await economy.creditPayout({
                    psid: b.psid,
                    thread_id: room.threadID,
                    betAmount: b.totalBet,
                    grossPayout: 0,
                    winProfit: 0
                });

                losers.push({
                    psid: b.psid,
                    name: b.name,
                    totalBet: b.totalBet,
                    details
                });
            }
        } catch (err) {
            console.error(`❌ [BauCua Settle Error] Cho user ${b.psid}:`, err);
        }
    }

    // 3. Chuẩn bị dữ liệu hiển thị kết quả
    const rolledNames = [m1.name, m2.name, m3.name].join(' - ');
    const outcomeData = {
        sessionID: room.sessionID,
        dice_indices: room.dice_indices,
        dice_keys: rolledKeys,
        dice_icons: rolledIcons,
        rolled_names: rolledNames,
        winners,
        losers,
        totalWinners: winners.length,
        totalLosers: losers.length,
        message: `🎉 Kết quả Bầu Cua: ${m1.icon} ${m1.name} | ${m2.icon} ${m2.name} | ${m3.icon} ${m3.name}`
    };

    room.lastRoundResult = outcomeData;
    room.phase = 'SHOW_RESULT';
    room.timeLeft = 7;

    // Ghi nhận lịch sử soi cầu
    recordHistory(room.threadID, {
        sessionID: room.sessionID,
        dice_keys: rolledKeys,
        dice_icons: rolledIcons,
        createdAt: Date.now()
    });

    // Thông báo trong khung chat nếu có người thắng lớn
    for (const w of winners) {
        if (w.winProfit >= 50000) {
            const winMsg = `🏆 [Chúc Mừng] ${w.name} vừa trúng ${w.netPayout.toLocaleString('vi-VN')} Xu Bầu Cua!`;
            addChatMessage(room.threadID, {
                psid: 'system',
                name: 'Hệ Thống',
                hasVip: true,
                message: winMsg,
                isSystem: true
            });
        }
    }

    // Broadcast kết quả mở bát tới toàn bộ clients trong phòng
    broadcast(room, 'round_result', outcomeData);
}

/**
 * Đặt cược vào phòng Bầu Cua của Thread
 */
async function placeBet(threadID, { psid, name, hasVip, bets }) {
    const room = getOrCreateRoom(threadID);
    ensureRoomTimer(room);

    if (room.phase !== 'WAITING_BETS') {
        const err = new Error('Phiên cược đã khóa! Vui lòng chờ phiên tiếp theo.');
        err.code = 'BET_CLOSED';
        throw err;
    }

    if (room.timeLeft <= 2) {
        const err = new Error('Hết thời gian cược! Đang chuẩn bị lắc bát.');
        err.code = 'BET_TIMEOUT';
        throw err;
    }

    if (!bets || typeof bets !== 'object') {
        const err = new Error('Dữ liệu cược không hợp lệ!');
        err.code = 'INVALID_BET';
        throw err;
    }

    // Làm sạch và kiểm tra các linh vật cược
    const cleanBets = {};
    let totalBet = 0;

    for (const [key, amount] of Object.entries(bets)) {
        const cleanKey = String(key).toLowerCase().trim();
        const amt = parseInt(amount, 10);

        if (!MASCOT_KEYS.includes(cleanKey)) {
            continue;
        }

        if (isNaN(amt) || amt < 1000) {
            continue;
        }

        cleanBets[cleanKey] = amt;
        totalBet += amt;
    }

    if (totalBet < 1000) {
        const err = new Error('Số tiền cược tối thiểu là 1,000 xu!');
        err.code = 'INVALID_AMOUNT';
        throw err;
    }

    // Trừ tiền cược tức thì trong database
    const deductRes = await economy.deductBet({
        psid,
        thread_id: threadID,
        betAmount: totalBet
    });

    // Ghi nhận vào danh sách cược của phiên
    const betRecord = {
        id: 'bc_bet_' + Date.now() + '_' + crypto.randomBytes(2).toString('hex'),
        psid: String(psid),
        name: name || 'Chiến Binh',
        hasVip: Boolean(hasVip),
        bets: cleanBets,
        totalBet,
        createdAt: Date.now()
    };

    room.bets.push(betRecord);

    // Cộng dồn vào quỹ từng linh vật
    for (const [k, v] of Object.entries(cleanBets)) {
        room.totalPerMascot[k] = (room.totalPerMascot[k] || 0) + v;
    }

    // Nếu cược lớn >= 50k, đẩy tin nhắn hệ thống vào Live Chat
    if (totalBet >= 50000) {
        const betSummary = Object.entries(cleanBets)
            .map(([k, amt]) => {
                const m = MASCOTS.find(item => item.key === k);
                return `${m?.icon || ''} ${amt.toLocaleString('vi-VN')}`;
            })
            .join(', ');

        addChatMessage(threadID, {
            psid: 'system',
            name: 'Hệ Thống',
            hasVip: false,
            message: `⚡ ${name} vừa cược tổng ${totalBet.toLocaleString('vi-VN')} Xu (${betSummary})`,
            isSystem: true
        });
    }

    // Broadcast sự kiện cược mới tới toàn bộ phòng
    broadcast(room, 'new_bet', {
        sessionID: room.sessionID,
        bet: betRecord,
        totalPerMascot: room.totalPerMascot
    });

    return {
        success: true,
        bet: betRecord,
        newBalance: deductRes.newBalance,
        totalPerMascot: room.totalPerMascot
    };
}

/**
 * Đăng ký client nhận Server-Sent Events (SSE) phòng Bầu Cua
 */
function registerSSEClient(threadID, req, res, user = null) {
    const room = getOrCreateRoom(threadID);
    ensureRoomTimer(room);

    // Thiết lập headers chuẩn cho Server-Sent Events
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
    });

    res.write(': connected\n\n');

    // Thêm client vào room Set
    room.clients.add(res);

    // Gửi dữ liệu khởi tạo phòng ngay khi kết nối
    const initPayload = {
        sessionID: room.sessionID,
        phase: room.phase,
        timeLeft: room.timeLeft,
        totalPerMascot: room.totalPerMascot,
        bets: room.bets.slice(-30),
        dice_indices: room.dice_indices,
        dice_keys: room.dice_keys,
        dice_icons: room.dice_icons,
        lastResult: room.lastRoundResult,
        history: getHistory(room.threadID, 20),
        chatBuffer: room.chatBuffer
    };

    res.write(`event: init_room\ndata: ${JSON.stringify(initPayload)}\n\n`);

    // Dọn dẹp kết nối khi client đóng tab/ngắt kết nối để chống rò rỉ RAM
    req.on('close', () => {
        room.clients.delete(res);
        try {
            res.end();
        } catch (_) {}
    });
}

/**
 * Thêm tin nhắn vào Live Chat của phòng Bầu Cua
 */
function addChatMessage(threadID, { psid, name, hasVip, message, isSystem = false }) {
    const room = getOrCreateRoom(threadID);
    const cleanMsg = String(message || '').trim().slice(0, 200);
    if (!cleanMsg) return null;

    const chatItem = {
        id: 'msg_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
        psid: psid ? String(psid) : null,
        name: name || 'Chiến Binh',
        hasVip: Boolean(hasVip),
        message: cleanMsg,
        isSystem: Boolean(isSystem),
        createdAt: Date.now()
    };

    room.chatBuffer.push(chatItem);
    if (room.chatBuffer.length > MAX_CHAT_BUFFER) {
        room.chatBuffer = room.chatBuffer.slice(-MAX_CHAT_BUFFER);
    }

    broadcast(room, 'new_chat', chatItem);
    return chatItem;
}

/**
 * Lấy lịch sử chat của phòng
 */
function getChatHistory(threadID) {
    const room = getOrCreateRoom(threadID);
    return room.chatBuffer;
}

function shutdownAllRooms() {
    for (const room of Object.values(rooms)) {
        if (room.timer) {
            clearInterval(room.timer);
            room.timer = null;
        }
        for (const clientRes of room.clients) {
            try { clientRes.end(); } catch (_) {}
        }
        room.clients.clear();
    }
}

module.exports = {
    MASCOTS,
    MASCOT_KEYS,
    getOrCreateRoom,
    placeBet,
    registerSSEClient,
    addChatMessage,
    getChatHistory,
    getHistory,
    shutdownAllRooms
};
