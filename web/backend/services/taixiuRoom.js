const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const economy = require('./economy');

const SOICAU_HISTORY_FILE = path.resolve(__dirname, '../../../cache/taixiu_soicau_history.json');
const MAX_SOICAU_PER_THREAD = 30;
const MAX_CHAT_BUFFER = 40;

// Bộ nhớ RAM quản lý các phòng cược Tài Xỉu theo từng Thread ID
const rooms = {};

/**
 * Lưu lịch sử soi cầu vào file JSON
 */
function recordSoiCau(threadID, entry) {
    try {
        const dirPath = path.dirname(SOICAU_HISTORY_FILE);
        if (!fs.existsSync(dirPath)) {
            fs.mkdirSync(dirPath, { recursive: true });
        }

        let store = {};
        if (fs.existsSync(SOICAU_HISTORY_FILE)) {
            try {
                store = JSON.parse(fs.readFileSync(SOICAU_HISTORY_FILE, 'utf8') || '{}');
            } catch (_) {
                store = {};
            }
        }

        const key = String(threadID);
        if (!Array.isArray(store[key])) {
            store[key] = [];
        }

        store[key].push(entry);
        if (store[key].length > MAX_SOICAU_PER_THREAD) {
            store[key] = store[key].slice(-MAX_SOICAU_PER_THREAD);
        }

        fs.writeFileSync(SOICAU_HISTORY_FILE, JSON.stringify(store, null, 2), 'utf8');
    } catch (err) {
        console.error('[TaiXiu Room] Không thể ghi file soi cầu:', err.message);
    }
}

/**
 * Lấy lịch sử soi cầu
 */
function getSoiCauHistory(threadID, limit = 20) {
    try {
        if (!fs.existsSync(SOICAU_HISTORY_FILE)) return [];
        const raw = fs.readFileSync(SOICAU_HISTORY_FILE, 'utf8');
        const store = JSON.parse(raw || '{}');
        const history = Array.isArray(store[String(threadID)]) ? store[String(threadID)] : [];
        return history.slice(-limit);
    } catch (_) {
        return [];
    }
}

/**
 * Khởi tạo hoặc lấy phòng Tài Xỉu theo thread_id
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
        bets: [], // [ { id, psid, name, hasVip, choice, amount, createdAt } ]
        totalTai: 0,
        totalXiu: 0,
        dice: [1, 2, 3],
        total: 6,
        result: 'xiu',
        isBao: false,
        lastRoundResult: null,
        chatBuffer: [
            {
                id: 'sys_' + Date.now(),
                isSystem: true,
                message: 'Chào mừng các bạn đến với Sàn Đấu Tài Xỉu DarkWin Live!',
                createdAt: Date.now()
            }
        ],
        clients: new Set(),
        timer: null
    };

    // Khởi động vòng lặp đếm ngược 1 giây
    room.timer = setInterval(() => {
        handleRoomTick(room);
    }, 1000);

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
 * Xử lý từng nhịp giây (Tick) của phòng cược
 */
async function handleRoomTick(room) {
    room.timeLeft = Math.max(0, room.timeLeft - 1);

    // 1. Pha Đang Nhận Cược (WAITING_BETS)
    if (room.phase === 'WAITING_BETS') {
        broadcast(room, 'tick', {
            phase: room.phase,
            timeLeft: room.timeLeft,
            sessionID: room.sessionID,
            totalTai: room.totalTai,
            totalXiu: room.totalXiu,
            betCount: room.bets.length
        });

        if (room.timeLeft <= 0) {
            // Chuyển sang pha Lắc Đĩa (ROLLING)
            room.phase = 'ROLLING';
            room.timeLeft = 5;

            broadcast(room, 'rolling', {
                sessionID: room.sessionID,
                phase: 'ROLLING',
                timeLeft: 5,
                totalTai: room.totalTai,
                totalXiu: room.totalXiu
            });
        }
        return;
    }

    // 2. Pha Lắc Đĩa (ROLLING)
    if (room.phase === 'ROLLING') {
        broadcast(room, 'tick', {
            phase: room.phase,
            timeLeft: room.timeLeft,
            sessionID: room.sessionID
        });

        if (room.timeLeft <= 0) {
            // Xúc xắc & Quyết toán
            await resolveRound(room);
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
            room.totalTai = 0;
            room.totalXiu = 0;

            broadcast(room, 'new_round', {
                sessionID: room.sessionID,
                phase: 'WAITING_BETS',
                timeLeft: 45,
                history: getSoiCauHistory(room.threadID, 20)
            });
        }
    }
}

/**
 * Mở bát, tính toán kết quả và quyết toán thưởng cho toàn bộ người chơi trong phiên
 */
async function resolveRound(room) {
    const d1 = crypto.randomInt(1, 7);
    const d2 = crypto.randomInt(1, 7);
    const d3 = crypto.randomInt(1, 7);
    const total = d1 + d2 + d3;
    const isBao = (d1 === d2 && d2 === d3);

    let result = 'xiu';
    if (isBao) {
        result = 'bao';
    } else if (total >= 11 && total <= 17) {
        result = 'tai';
    } else {
        result = 'xiu';
    }

    room.dice = [d1, d2, d3];
    room.total = total;
    room.result = result;
    room.isBao = isBao;

    const winners = [];
    const losers = [];

    // Trả thưởng tuần tự an toàn
    for (const b of room.bets) {
        const isWin = !isBao && (b.choice === result);
        try {
            if (isWin) {
                const grossPayout = b.amount * 2;
                const winProfit = b.amount;
                const payoutResult = await economy.creditPayout({
                    psid: b.psid,
                    thread_id: room.threadID,
                    betAmount: b.amount,
                    grossPayout,
                    winProfit
                });
                winners.push({
                    psid: b.psid,
                    name: b.name,
                    choice: b.choice,
                    amount: b.amount,
                    netPayout: payoutResult.netPayout,
                    newBalance: payoutResult.newBalance
                });
            } else {
                // Người thua: Quỹ boss đã thu tiền lúc deductBet, cập nhật boss
                await economy.creditPayout({
                    psid: b.psid,
                    thread_id: room.threadID,
                    betAmount: b.amount,
                    grossPayout: 0,
                    winProfit: 0
                });
                losers.push({
                    psid: b.psid,
                    name: b.name,
                    choice: b.choice,
                    amount: b.amount
                });
            }
        } catch (err) {
            console.error(`[TaiXiu Room] Lỗi quyết toán cho ${b.psid}:`, err.message);
        }
    }

    // Ghi nhận lịch sử soi cầu
    recordSoiCau(room.threadID, {
        sessionID: room.sessionID,
        result,
        total,
        dice1: d1,
        dice2: d2,
        dice3: d3,
        createdAt: Date.now()
    });

    const roundResult = {
        sessionID: room.sessionID,
        dice: [d1, d2, d3],
        total,
        result,
        isBao,
        winners,
        losers,
        totalTai: room.totalTai,
        totalXiu: room.totalXiu,
        message: isBao 
            ? `💥 BÃO (${d1}-${d2}-${d3})! Toàn bộ 2 cửa Tài & Xỉu đều thua!` 
            : `🎉 Kết quả: ${result.toUpperCase()} (${d1}-${d2}-${d3} = ${total} điểm)`
    };

    room.lastRoundResult = roundResult;
    room.phase = 'SHOW_RESULT';
    room.timeLeft = 7;

    // Gửi thông báo hệ thống vào khung chat
    addChatMessage(room.threadID, {
        isSystem: true,
        message: `🏁 Phiên #${room.sessionID} kết thúc: [${result.toUpperCase()}] ${d1}-${d2}-${d3} (${total}đ). ${winners.length} người thắng!`,
        createdAt: Date.now()
    });

    broadcast(room, 'round_result', roundResult);
}

/**
 * Thêm client SSE vào phòng và gửi dữ liệu khởi tạo
 */
function registerSSEClient(threadID, req, res, user) {
    const room = getOrCreateRoom(threadID);

    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
    });

    res.write(`: connected\n\n`);

    // Gửi state khởi tạo
    const initState = {
        sessionID: room.sessionID,
        phase: room.phase,
        timeLeft: room.timeLeft,
        totalTai: room.totalTai,
        totalXiu: room.totalXiu,
        bets: room.bets,
        dice: room.dice,
        total: room.total,
        result: room.result,
        lastResult: room.lastRoundResult,
        history: getSoiCauHistory(room.threadID, 20),
        chatBuffer: room.chatBuffer
    };

    res.write(`event: init_room\ndata: ${JSON.stringify(initState)}\n\n`);

    room.clients.add(res);

    // Chống Memory Leak: dọn dẹp client khi tab đóng hoặc mất kết nối
    req.on('close', () => {
        room.clients.delete(res);
    });
}

/**
 * Người chơi đặt cược vào phòng Tài Xỉu
 */
async function placeBet(threadID, { psid, name, hasVip, choice, amount }) {
    const room = getOrCreateRoom(threadID);

    if (room.phase !== 'WAITING_BETS') {
        const err = new Error('Phiên cược đã khóa! Vui lòng đợi ván tiếp theo.');
        err.code = 'BET_CLOSED';
        throw err;
    }

    if (room.timeLeft <= 2) {
        const err = new Error('Hết thời gian đặt cược! Đang chuẩn bị lắc đĩa.');
        err.code = 'BET_TIMEOUT';
        throw err;
    }

    const cleanChoice = String(choice).toLowerCase().trim();
    if (!['tai', 'xiu'].includes(cleanChoice)) {
        const err = new Error('Cửa cược không hợp lệ! Vui lòng chọn "tai" hoặc "xiu".');
        err.code = 'INVALID_CHOICE';
        throw err;
    }

    const numAmount = parseInt(amount, 10);
    if (isNaN(numAmount) || numAmount < 1000) {
        const err = new Error('Số tiền cược tối thiểu là 1,000 xu!');
        err.code = 'INVALID_AMOUNT';
        throw err;
    }

    // 1. Trừ tiền cược tức thì trong SQLite Transaction
    const deduction = await economy.deductBet({
        psid,
        thread_id: threadID,
        betAmount: numAmount
    });

    // 2. Ghi nhận cược vào RAM state của phòng
    const betEntry = {
        id: 'bet_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
        psid: String(psid),
        name: name || 'Chiến Binh',
        hasVip: Boolean(hasVip),
        choice: cleanChoice,
        amount: numAmount,
        createdAt: Date.now()
    };

    room.bets.push(betEntry);
    if (cleanChoice === 'tai') {
        room.totalTai += numAmount;
    } else {
        room.totalXiu += numAmount;
    }

    // 3. Broadcast sự kiện cược mới tới toàn bộ người trong phòng
    broadcast(room, 'new_bet', {
        bet: betEntry,
        totalTai: room.totalTai,
        totalXiu: room.totalXiu,
        sessionID: room.sessionID
    });

    // 4. Nếu cược số tiền lớn (>= 50k), tạo thông báo System Alert trong Chat
    if (numAmount >= 50000) {
        addChatMessage(threadID, {
            isSystem: true,
            message: `⚡ ${name || 'Ai đó'} vừa vào ${numAmount.toLocaleString('vi-VN')} Xu cửa [${cleanChoice.toUpperCase()}]!`
        });
    }

    return {
        success: true,
        bet: betEntry,
        newBalance: deduction.newBalance,
        totalTai: room.totalTai,
        totalXiu: room.totalXiu
    };
}

/**
 * Gửi tin nhắn vào Live Chat của phòng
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

    // Broadcast tới tất cả người xem
    broadcast(room, 'new_chat', chatItem);
    return chatItem;
}

/**
 * Lấy lịch sử chat của phòng
 */
function getChatHistory(threadID) {
    const room = getOrCreateRoom(threadID);
    return room.chatBuffer || [];
}

module.exports = {
    getOrCreateRoom,
    registerSSEClient,
    placeBet,
    addChatMessage,
    getChatHistory,
    getSoiCauHistory
};
