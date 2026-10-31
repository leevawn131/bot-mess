const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { verifyGameSession } = require('../middleware/auth');
const economy = require('../services/economy');
const taixiuRoom = require('../services/taixiuRoom');
const baucuaRoom = require('../services/baucuaRoom');

const router = express.Router();

// File lịch sử soi cầu Tài Xỉu
const SOICAU_HISTORY_FILE = path.resolve(__dirname, '../../../cache/taixiu_soicau_history.json');
const MAX_SOICAU_PER_THREAD = 30;

const BAU_CUA_MASCOTS = [
    { key: 'bau', name: 'Bầu', icon: '🍐' },
    { key: 'cua', name: 'Cua', icon: '🦀' },
    { key: 'tom', name: 'Tôm', icon: '🦐' },
    { key: 'ca', name: 'Cá', icon: '🐟' },
    { key: 'ga', name: 'Gà', icon: '🐓' },
    { key: 'nai', name: 'Nai', icon: '🦌' }
];

const DICE_ICONS = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];

/**
 * GET /api/game/profile
 * Lấy thông tin tài khoản, số dư, cấp độ, thể lực và quyền hạn của người chơi trong Server hiện tại
 */
router.get('/profile', verifyGameSession, async (req, res) => {
    try {
        const { psid, thread_id } = req.gameSession;
        const profile = await economy.getUserProfile(psid, thread_id);

        return res.json({
            success: true,
            profile
        });
    } catch (err) {
        console.error('❌ [Game Profile Error]:', err);
        return res.status(500).json({
            success: false,
            message: 'Không thể tải thông tin nhân vật: ' + err.message
        });
    }
});

/**
 * GET /api/game/taixiu/stream
 * Kết nối Server-Sent Events (SSE) đồng bộ phiên chơi Tài Xỉu & Live Chat thời gian thực
 */
router.get('/taixiu/stream', verifyGameSession, (req, res) => {
    try {
        const { psid, thread_id } = req.gameSession;
        taixiuRoom.registerSSEClient(thread_id, req, res, req.user);
    } catch (err) {
        console.error('❌ [SSE Stream Error]:', err);
        res.status(500).end();
    }
});

/**
 * GET /api/game/taixiu/history
 * Lấy lịch sử 20 phiên Tài Xỉu gần nhất của Server hiện tại
 */
router.get('/taixiu/history', verifyGameSession, async (req, res) => {
    try {
        const { thread_id } = req.gameSession;
        const history = taixiuRoom.getSoiCauHistory(thread_id, 20);

        return res.json({
            success: true,
            history
        });
    } catch (err) {
        return res.status(500).json({
            success: false,
            message: 'Lỗi tải lịch sử soi cầu.'
        });
    }
});

/**
 * POST /api/game/taixiu/bet
 * Đặt cược vào phòng Tài Xỉu đồng bộ cả nhóm
 */
router.post('/taixiu/bet', verifyGameSession, async (req, res) => {
    try {
        const { psid, thread_id } = req.gameSession;
        const { choice, amount } = req.body;

        const profile = await economy.getUserProfile(psid, thread_id);

        const betResult = await taixiuRoom.placeBet(thread_id, {
            psid,
            name: profile.name,
            hasVip: profile.has_vip,
            choice,
            amount
        });

        return res.json({
            success: true,
            message: `Đặt cược thành công ${parseInt(amount, 10).toLocaleString('vi-VN')} xu vào cửa ${String(choice).toUpperCase()}!`,
            ...betResult
        });

    } catch (err) {
        if (['INSUFFICIENT_BALANCE', 'BET_CLOSED', 'BET_TIMEOUT', 'INVALID_CHOICE', 'INVALID_AMOUNT'].includes(err.code)) {
            return res.status(400).json({
                success: false,
                code: err.code,
                message: err.message,
                current_balance: err.currentBalance
            });
        }
        console.error('❌ [Game TaiXiu Error]:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi máy chủ khi xử lý ván cược Tài Xỉu: ' + err.message
        });
    }
});

/**
 * POST /api/game/chat/send
 * Gửi tin nhắn vào Live Chat của phòng
 */
router.post('/chat/send', verifyGameSession, async (req, res) => {
    try {
        const { psid, thread_id } = req.gameSession;
        const { message } = req.body;

        if (!message || typeof message !== 'string' || !message.trim()) {
            return res.status(400).json({
                success: false,
                message: 'Nội dung tin nhắn không được để trống!'
            });
        }

        const profile = await economy.getUserProfile(psid, thread_id);
        const chatItem = taixiuRoom.addChatMessage(thread_id, {
            psid,
            name: profile.name,
            hasVip: profile.has_vip,
            message: message.trim()
        });

        return res.json({
            success: true,
            chatItem
        });
    } catch (err) {
        console.error('❌ [Chat Send Error]:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi gửi tin nhắn: ' + err.message
        });
    }
});

/**
 * GET /api/game/chat/history
 * Lấy lịch sử 40 tin nhắn gần nhất của phòng
 */
router.get('/chat/history', verifyGameSession, (req, res) => {
    try {
        const { thread_id } = req.gameSession;
        const messages = taixiuRoom.getChatHistory(thread_id);
        return res.json({
            success: true,
            messages
        });
    } catch (err) {
        return res.status(500).json({
            success: false,
            message: 'Lỗi tải lịch sử chat.'
        });
    }
});

/**
 * GET /api/game/baucua/stream
 * Kết nối Server-Sent Events (SSE) đồng bộ phiên chơi Bầu Cua thời gian thực
 */
router.get('/baucua/stream', verifyGameSession, (req, res) => {
    try {
        const { thread_id } = req.gameSession;
        baucuaRoom.registerSSEClient(thread_id, req, res, req.user);
    } catch (err) {
        console.error('❌ [BauCua SSE Stream Error]:', err);
        res.status(500).end();
    }
});

/**
 * GET /api/game/baucua/history
 * Lấy lịch sử 20 phiên Bầu Cua gần nhất của Server hiện tại
 */
router.get('/baucua/history', verifyGameSession, (req, res) => {
    try {
        const { thread_id } = req.gameSession;
        const history = baucuaRoom.getHistory(thread_id, 20);
        return res.json({
            success: true,
            history
        });
    } catch (err) {
        return res.status(500).json({
            success: false,
            message: 'Lỗi tải lịch sử Bầu Cua.'
        });
    }
});

/**
 * POST /api/game/baucua/bet
 * Đặt cược vào phòng Bầu Cua Tôm Cá đồng bộ cả nhóm
 */
router.post('/baucua/bet', verifyGameSession, async (req, res) => {
    try {
        const { psid, thread_id } = req.gameSession;
        const { bets } = req.body;

        const profile = await economy.getUserProfile(psid, thread_id);

        const betResult = await baucuaRoom.placeBet(thread_id, {
            psid,
            name: profile.name,
            hasVip: profile.has_vip,
            bets
        });

        return res.json({
            success: true,
            message: `Đặt cược Bầu Cua thành công!`,
            ...betResult
        });

    } catch (err) {
        if (['INSUFFICIENT_BALANCE', 'BET_CLOSED', 'BET_TIMEOUT', 'INVALID_BET', 'INVALID_AMOUNT'].includes(err.code)) {
            return res.status(400).json({
                success: false,
                code: err.code,
                message: err.message,
                current_balance: err.currentBalance
            });
        }
        console.error('❌ [Game BauCua Error]:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi máy chủ khi xử lý ván cược Bầu Cua: ' + err.message
        });
    }
});

module.exports = router;
