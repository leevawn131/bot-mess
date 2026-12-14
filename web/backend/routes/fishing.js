const express = require('express');
const path = require('path');
const { verifyGameSession } = require('../middleware/auth');
const { getConnection } = require(path.resolve(__dirname, '../../../modules/utils/database'));
const { consumeEnergy, readAndSyncEnergy } = require(path.resolve(__dirname, '../../../modules/utils/energySystem'));

const router = express.Router();
const verifyGameToken = verifyGameSession;

// Cooldown câu cá: 45 giây
const COOLDOWN_MS = 45000;
const ENERGY_COST = 8;

// Bộ nhớ RAM quản lý Cooldown câu cá theo PSID
const fishingCooldowns = new Map();

// Bộ nhớ RAM quản lý Phòng Hồ Câu Multiplayer theo ThreadID
// fishingRooms: Map<thread_id, Map<psid, { psid, name, avatar, status, sseRes }>>
const fishingRooms = new Map();

function broadcastToRoom(threadId, eventData) {
    const room = fishingRooms.get(String(threadId));
    if (!room || room.size === 0) return;
    const payload = `data: ${JSON.stringify(eventData)}\n\n`;
    for (const [_, player] of room) {
        if (player.sseRes) {
            try {
                player.sseRes.write(payload);
            } catch (err) {
                // Bỏ qua lỗi ngắt kết nối
            }
        }
    }
}

// Bảng dữ liệu cá chuẩn 1:1 từ modules/commands/minigame/cauca.js
const FISH_DATABASE = {
  THUONG: [
    { name: 'Cá Rô Đồng', emoji: '🐟', minSize: 10, maxSize: 25, baseWeight: 0.2, basePrice: 1500 },
    { name: 'Cá Chép', emoji: '🐟', minSize: 20, maxSize: 45, baseWeight: 1.2, basePrice: 2500 },
    { name: 'Cá Trắm Cỏ', emoji: '🐟', minSize: 25, maxSize: 55, baseWeight: 2.0, basePrice: 3500 },
    { name: 'Cá Lóc Đồng', emoji: '🐟', minSize: 20, maxSize: 50, baseWeight: 1.5, basePrice: 3000 },
    { name: 'Cá Mè Vinh', emoji: '🐟', minSize: 15, maxSize: 40, baseWeight: 0.8, basePrice: 2000 }
  ],
  HIEM: [
    { name: 'Cá Hồi Đại Tây Dương', emoji: '🐠', minSize: 40, maxSize: 85, baseWeight: 4.5, basePrice: 12000 },
    { name: 'Cá Tầm Hoàng Gia', emoji: '🐠', minSize: 50, maxSize: 120, baseWeight: 8.0, basePrice: 18000 },
    { name: 'Cá Ngừ Vây Xanh', emoji: '🐠', minSize: 60, maxSize: 150, baseWeight: 25.0, basePrice: 28000 },
    { name: 'Cá Chình Biển', emoji: '🐍', minSize: 50, maxSize: 130, baseWeight: 6.0, basePrice: 15000 }
  ],
  CUC_HIEM: [
    { name: 'Cá Mập Trắng', emoji: '🦈', minSize: 120, maxSize: 320, baseWeight: 180.0, basePrice: 70000 },
    { name: 'Cá Voi Sát Thủ', emoji: '🐋', minSize: 200, maxSize: 480, baseWeight: 450.0, basePrice: 120000 },
    { name: 'Cá Hố Rồng', emoji: '🐉', minSize: 150, maxSize: 350, baseWeight: 120.0, basePrice: 180000 }
  ],
  HUYEN_THOAI: [
    { name: 'Cá Rồng Hoàng Kim', emoji: '✨', minSize: 100, maxSize: 250, baseWeight: 80.0, basePrice: 450000 },
    { name: 'Cá Thần Tài Ngà Ngọc', emoji: '🔱', minSize: 120, maxSize: 280, baseWeight: 110.0, basePrice: 850000 }
  ],
  THAN_THOAI: [
    { name: 'Quái Vật Leviathan', emoji: '🦑', minSize: 500, maxSize: 1500, baseWeight: 2500.0, basePrice: 2500000 },
    { name: 'Thần Biển Poseidon', emoji: '🔱', minSize: 600, maxSize: 1800, baseWeight: 4000.0, basePrice: 5000000 }
  ]
};

function generateFishSize(minSize, maxSize) {
  const u = (Math.random() + Math.random() + Math.random()) / 3;
  const size = minSize + u * (maxSize - minSize);
  return Math.round(size * 10) / 10;
}

/**
 * GET /api/fishing/status
 * Trả về thể lực, cooldown, cần câu & mồi câu đang có, giỏ cá
 */
router.get('/status', verifyGameToken, async (req, res) => {
    const { psid, thread_id } = req.gameSession;
    let connection;

    try {
        connection = await getConnection();

        // 1. Thể lực hiện tại
        const energyData = await readAndSyncEnergy(connection, String(thread_id), String(psid));
        const currentEnergy = energyData.ok ? energyData.energy : 100;
        const maxEnergy = energyData.ok ? energyData.maxEnergy : 100;

        // 2. Cooldown 45s
        const lastCast = fishingCooldowns.get(String(psid)) || 0;
        const timePassed = Date.now() - lastCast;
        const inCooldown = timePassed < COOLDOWN_MS;
        const cooldownSeconds = inCooldown ? Math.ceil((COOLDOWN_MS - timePassed) / 1000) : 0;

        // 3. Kiểm tra Cần & Mồi trong túi đồ
        const [itemsRows] = await connection.execute(
            `SELECT ui.item_key, ui.uses_left, si.name, si.type, si.effect_value, si.price, si.description
             FROM user_inventory ui 
             JOIN shop_items si ON ui.item_key = si.item_key 
             WHERE ui.thread_id = ? AND ui.psid = ? AND ui.uses_left > 0 AND si.type IN ('fishing_rod', 'fishing_bait')`,
            [String(thread_id), String(psid)]
        );

        const rod = itemsRows.find(i => i.type === 'fishing_rod') || null;
        const bait = itemsRows.find(i => i.type === 'fishing_bait') || null;

        // 4. Kiểm tra giỏ cá
        const [basketRows] = await connection.execute(
            `SELECT COUNT(*) AS total_count, COALESCE(SUM(price), 0) AS total_value 
             FROM user_caught_fish 
             WHERE thread_id = ? AND psid = ?`,
            [String(thread_id), String(psid)]
        );

        const basketCount = basketRows.length > 0 ? (parseInt(basketRows[0].total_count, 10) || 0) : 0;
        const basketEstimatedValue = basketRows.length > 0 ? (parseInt(basketRows[0].total_value, 10) || 0) : 0;

        // 5. Lấy danh sách dụng cụ câu cá trong Shop
        const [shopGear] = await connection.execute(
            `SELECT item_key, name, price, type, effect_value, uses, description 
             FROM shop_items 
             WHERE type IN ('fishing_rod', 'fishing_bait') 
             ORDER BY type, price ASC`
        );

        return res.json({
            success: true,
            energy: currentEnergy,
            maxEnergy,
            cooldownSeconds,
            rod,
            bait,
            basketCount,
            basketEstimatedValue,
            shopGear: shopGear || []
        });

    } catch (err) {
        console.error('❌ [Fishing API] Lỗi GET /status:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi khi tải thông tin hồ câu: ' + err.message
        });
    } finally {
        if (connection && typeof connection.release === 'function') {
            connection.release();
        }
    }
});

/**
 * POST /api/fishing/cast
 * Quăng cần câu cá (tiêu hao 8 thể lực, trừ 1 lượt cần & mồi)
 */
router.post('/cast', verifyGameToken, async (req, res) => {
    const { psid, thread_id } = req.gameSession;
    let connection;

    try {
        connection = await getConnection();

        // 1. Kiểm tra Cooldown 45s
        const lastCast = fishingCooldowns.get(String(psid)) || 0;
        const timePassed = Date.now() - lastCast;
        if (timePassed < COOLDOWN_MS) {
            const timeLeft = Math.ceil((COOLDOWN_MS - timePassed) / 1000);
            return res.status(400).json({
                success: false,
                status: 'cooldown',
                message: `Vui lòng nghỉ ngơi ${timeLeft} giây trước khi quăng cần tiếp.`,
                timeLeft
            });
        }

        // 2. Trừ 8 thể lực
        const energyUse = await consumeEnergy(connection, String(thread_id), String(psid), ENERGY_COST);
        if (!energyUse.ok) {
            return res.status(400).json({
                success: false,
                status: 'not_enough_energy',
                message: energyUse.message || 'Không đủ 8 thể lực để quăng cần câu!',
                energy: energyUse.energy,
                maxEnergy: energyUse.maxEnergy
            });
        }

        // 3. Kiểm tra Cần & Mồi
        const [itemsRows] = await connection.execute(
            `SELECT ui.item_key, ui.uses_left, si.name, si.type, si.effect_value 
             FROM user_inventory ui 
             JOIN shop_items si ON ui.item_key = si.item_key 
             WHERE ui.thread_id = ? AND ui.psid = ? AND ui.uses_left > 0 AND si.type IN ('fishing_rod', 'fishing_bait')`,
            [String(thread_id), String(psid)]
        );

        const rod = itemsRows.find(i => i.type === 'fishing_rod');
        const bait = itemsRows.find(i => i.type === 'fishing_bait');

        if (!rod) {
            return res.status(400).json({
                success: false,
                status: 'missing_rod',
                message: 'Bạn chưa trang bị Cần câu! Hãy vào Cửa hàng để sắm một chiếc cần phù hợp.'
            });
        }

        if (!bait) {
            return res.status(400).json({
                success: false,
                status: 'missing_bait',
                message: 'Bạn đã hết Mồi câu! Hãy ghé Cửa hàng mua thêm mồi để tiếp tục câu cá.'
            });
        }

        // Broadcast ngay trạng thái 'casting' cho người chơi này đến cả bờ hồ
        broadcastToRoom(thread_id, {
            type: 'PLAYER_STATUS',
            psid: String(psid),
            status: 'casting'
        });
        const room = fishingRooms.get(String(thread_id));
        if (room && room.has(String(psid))) {
            room.get(String(psid)).status = 'casting';
        }

        // Bắt đầu Transaction SQLite
        await connection.beginTransaction();

        try {
            // Trừ 1 lượt sử dụng của cần và mồi
            await connection.execute(
                `UPDATE user_inventory SET uses_left = uses_left - 1 WHERE thread_id = ? AND psid = ? AND item_key = ?`,
                [String(thread_id), String(psid), rod.item_key]
            );
            await connection.execute(
                `UPDATE user_inventory SET uses_left = uses_left - 1 WHERE thread_id = ? AND psid = ? AND item_key = ?`,
                [String(thread_id), String(psid), bait.item_key]
            );

            // Xóa trang bị nếu hết độ bền
            await connection.execute(
                `DELETE FROM user_inventory WHERE thread_id = ? AND psid = ? AND uses_left <= 0`,
                [String(thread_id), String(psid)]
            );

            const remainingRodUses = Math.max(0, rod.uses_left - 1);
            const remainingBaitUses = Math.max(0, bait.uses_left - 1);

            // 4. Quay số sự kiện đặc biệt
            const randEvent = Math.random() * 100;
            let resultPayload = {};

            // Sự kiện 1: 7% Đứt dây câu / Sổng mất cá
            if (randEvent < 7) {
                await connection.commit();
                fishingCooldowns.set(String(psid), Date.now());

                // Broadcast trạng thái đứt dây
                broadcastToRoom(thread_id, {
                    type: 'PLAYER_STATUS',
                    psid: String(psid),
                    status: 'snapped'
                });
                setTimeout(() => {
                    broadcastToRoom(thread_id, { type: 'PLAYER_STATUS', psid: String(psid), status: 'idle' });
                    const r = fishingRooms.get(String(thread_id));
                    if (r && r.has(String(psid))) r.get(String(psid)).status = 'idle';
                }, 3000);

                return res.json({
                    success: true,
                    status: 'snapped',
                    message: '💥 Một con cá quá khỏe đã giật mạnh làm ĐỨT DÂY CÂU và sổng mất!',
                    energy: energyUse.energy,
                    maxEnergy: energyUse.maxEnergy,
                    rod: { ...rod, uses_left: remainingRodUses },
                    bait: { ...bait, uses_left: remainingBaitUses }
                });
            }

            // Sự kiện 2: 5% (7 <= randEvent < 12) Rương báu hoặc Rác biển
            if (randEvent >= 7 && randEvent < 12) {
                const isTreasure = Math.random() < 0.5;

                if (isTreasure) {
                    // Trúng rương báu 15,000 - 60,000 xu
                    const goldBonus = Math.floor(Math.random() * 45000) + 15000;

                    await connection.execute(
                        `UPDATE messenger_users SET credits = credits + ? WHERE thread_id = ? AND psid = ?`,
                        [goldBonus, String(thread_id), String(psid)]
                    );

                    await connection.commit();
                    fishingCooldowns.set(String(psid), Date.now());

                    broadcastToRoom(thread_id, {
                        type: 'PLAYER_STATUS',
                        psid: String(psid),
                        status: 'idle'
                    });
                    if (room && room.has(String(psid))) {
                        room.get(String(psid)).status = 'idle';
                    }

                    return res.json({
                        success: true,
                        status: 'treasure',
                        goldBonus,
                        message: `🧰 Bạn vừa vớt được một RƯƠNG BÁU BIỂN CỔ chứa +${goldBonus.toLocaleString('vi-VN')} Xu!`,
                        energy: energyUse.energy,
                        maxEnergy: energyUse.maxEnergy,
                        rod: { ...rod, uses_left: remainingRodUses },
                        bait: { ...bait, uses_left: remainingBaitUses }
                    });

                } else {
                    // Trúng lốp xe cũ phế liệu (500 xu)
                    await connection.execute(
                        `INSERT INTO user_caught_fish (psid, thread_id, fish_name, rarity, size_cm, weight_kg, price, is_king) 
                         VALUES (?, ?, 'Lốp Xe Cũ Phế Liệu', 'Rác Biển', 80.0, 15.0, 500, 0)`,
                        [String(psid), String(thread_id)]
                    );

                    await connection.commit();
                    fishingCooldowns.set(String(psid), Date.now());

                    broadcastToRoom(thread_id, {
                        type: 'PLAYER_STATUS',
                        psid: String(psid),
                        status: 'trash'
                    });
                    setTimeout(() => {
                        broadcastToRoom(thread_id, { type: 'PLAYER_STATUS', psid: String(psid), status: 'idle' });
                        const r = fishingRooms.get(String(thread_id));
                        if (r && r.has(String(psid))) r.get(String(psid)).status = 'idle';
                    }, 3000);

                    return res.json({
                        success: true,
                        status: 'trash',
                        fish: {
                            name: 'Lốp Xe Cũ Phế Liệu',
                            emoji: '🛞',
                            rarity: 'Rác Biển',
                            sizeCm: 80.0,
                            weightKg: 15.0,
                            price: 500,
                            isKing: 0
                        },
                        message: '👟 Ẹp... Bạn vừa kéo lên được một chiếc... LỐP XE CŨ PHẾ LIỆU (500 Xu)!',
                        energy: energyUse.energy,
                        maxEnergy: energyUse.maxEnergy,
                        rod: { ...rod, uses_left: remainingRodUses },
                        bait: { ...bait, uses_left: remainingBaitUses }
                    });
                }
            }

            // Sự kiện 3: 88% Câu trúng cá thành công!
            const luckBonus = ((rod.effect_value || 0) + (bait.effect_value || 0)) / 100;
            const rarityRoll = Math.random() * 100;

            let selectedRarity = 'THUONG';
            let rarityText = '🟢 Thường';

            if (rarityRoll < 0.5 + luckBonus * 0.8) {
                selectedRarity = 'THAN_THOAI';
                rarityText = '🔴 Thần Thoại';
            } else if (rarityRoll < 4 + luckBonus * 2) {
                selectedRarity = 'HUYEN_THOAI';
                rarityText = '🟡 Huyền Thoại';
            } else if (rarityRoll < 13 + luckBonus * 4) {
                selectedRarity = 'CUC_HIEM';
                rarityText = '🟣 Cực Hiếm';
            } else if (rarityRoll < 35 + luckBonus * 6) {
                selectedRarity = 'HIEM';
                rarityText = '🔵 Hiếm';
            }

            const fishList = FISH_DATABASE[selectedRarity];
            const fishSpec = fishList[Math.floor(Math.random() * fishList.length)];

            const sizeCm = generateFishSize(fishSpec.minSize, fishSpec.maxSize);
            const avgSize = (fishSpec.minSize + fishSpec.maxSize) / 2;

            const weightKg = Math.round((fishSpec.baseWeight * Math.pow(sizeCm / avgSize, 2.5)) * 10) / 10;

            const isKing = sizeCm >= (fishSpec.minSize + 0.88 * (fishSpec.maxSize - fishSpec.minSize)) ? 1 : 0;
            const kingMultiplier = isKing ? (1.5 + Math.random() * 0.5) : 1.0;

            const rawPrice = fishSpec.basePrice * Math.pow(sizeCm / avgSize, 1.5) * kingMultiplier;
            const finalPrice = Math.round(rawPrice / 100) * 100;

            // Lưu cá vào bảng user_caught_fish
            await connection.execute(
                `INSERT INTO user_caught_fish (psid, thread_id, fish_name, rarity, size_cm, weight_kg, price, is_king) 
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [String(psid), String(thread_id), fishSpec.name, rarityText, sizeCm, weightKg, finalPrice, isKing]
            );

            await connection.commit();
            fishingCooldowns.set(String(psid), Date.now());

            broadcastToRoom(thread_id, {
                type: 'PLAYER_STATUS',
                psid: String(psid),
                status: 'idle'
            });
            if (room && room.has(String(psid))) {
                room.get(String(psid)).status = 'idle';
            }

            return res.json({
                success: true,
                status: 'fish',
                fish: {
                    name: fishSpec.name,
                    emoji: fishSpec.emoji,
                    rarity: rarityText,
                    tier: selectedRarity,
                    sizeCm,
                    weightKg,
                    price: finalPrice,
                    isKing: Boolean(isKing)
                },
                energy: energyUse.energy,
                maxEnergy: energyUse.maxEnergy,
                rod: { ...rod, uses_left: remainingRodUses },
                bait: { ...bait, uses_left: remainingBaitUses },
                message: isKing 
                    ? `👑 CÁ KỶ LỤC! Bạn đã giật được ${fishSpec.name} khổng lồ (${sizeCm}cm, ${finalPrice.toLocaleString('vi-VN')} Xu)!`
                    : `🎣 Câu thành công ${fishSpec.name} (${sizeCm}cm, ${finalPrice.toLocaleString('vi-VN')} Xu)!`
            });

        } catch (txErr) {
            await connection.rollback();
            throw txErr;
        }

    } catch (err) {
        console.error('❌ [Fishing API] Lỗi POST /cast:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi máy chủ khi quăng cần câu: ' + err.message
        });
    } finally {
        if (connection && typeof connection.release === 'function') {
            connection.release();
        }
    }
});

/**
 * GET /api/fishing/basket
 * Lấy toàn bộ danh sách cá đang lưu giữ trong giỏ
 */
router.get('/basket', verifyGameToken, async (req, res) => {
    const { psid, thread_id } = req.gameSession;
    let connection;

    try {
        connection = await getConnection();

        const [rows] = await connection.execute(
            `SELECT id, fish_name, rarity, size_cm, weight_kg, price, is_king, caught_at 
             FROM user_caught_fish 
             WHERE thread_id = ? AND psid = ? 
             ORDER BY id DESC`,
            [String(thread_id), String(psid)]
        );

        let totalValue = 0;
        let kingCount = 0;
        const fishList = rows.map(f => {
            totalValue += f.price || 0;
            if (f.is_king) kingCount++;
            return {
                id: f.id,
                name: f.fish_name,
                rarity: f.rarity,
                sizeCm: f.size_cm,
                weightKg: f.weight_kg,
                price: f.price,
                isKing: Boolean(f.is_king),
                caughtAt: f.caught_at
            };
        });

        return res.json({
            success: true,
            count: fishList.length,
            totalValue,
            kingCount,
            fishList
        });

    } catch (err) {
        console.error('❌ [Fishing API] Lỗi GET /basket:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi khi tải giỏ cá: ' + err.message
        });
    } finally {
        if (connection && typeof connection.release === 'function') {
            connection.release();
        }
    }
});

/**
 * POST /api/fishing/sell-all
 * Bán toàn bộ cá trong giỏ quy đổi thành xu
 */
router.post('/sell-all', verifyGameToken, async (req, res) => {
    const { psid, thread_id } = req.gameSession;
    let connection;

    try {
        connection = await getConnection();

        // 1. Lấy danh sách cá hiện tại
        const [fishRows] = await connection.execute(
            `SELECT price, is_king FROM user_caught_fish WHERE thread_id = ? AND psid = ?`,
            [String(thread_id), String(psid)]
        );

        if (fishRows.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'Giỏ cá của bạn đang trống! Hãy đi câu cá trước khi bán.'
            });
        }

        let totalXu = 0;
        let kingCount = 0;
        fishRows.forEach(f => {
            totalXu += f.price || 0;
            if (f.is_king) kingCount++;
        });

        // 2. Transaction xóa cá và cộng xu
        await connection.beginTransaction();

        try {
            await connection.execute(
                `DELETE FROM user_caught_fish WHERE thread_id = ? AND psid = ?`,
                [String(thread_id), String(psid)]
            );

            await connection.execute(
                `UPDATE messenger_users SET credits = credits + ? WHERE thread_id = ? AND psid = ?`,
                [totalXu, String(thread_id), String(psid)]
            );

            const [userRows] = await connection.execute(
                `SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?`,
                [String(thread_id), String(psid)]
            );

            await connection.commit();

            const newBalance = userRows.length > 0 ? (parseInt(userRows[0].credits, 10) || 0) : 0;

            return res.json({
                success: true,
                soldCount: fishRows.length,
                kingCount,
                totalEarned: totalXu,
                newBalance,
                message: `Bán thành công ${fishRows.length} con cá thu về +${totalXu.toLocaleString('vi-VN')} Xu!`
            });

        } catch (txErr) {
            await connection.rollback();
            throw txErr;
        }

    } catch (err) {
        console.error('❌ [Fishing API] Lỗi POST /sell-all:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi khi bán toàn bộ cá: ' + err.message
        });
    } finally {
        if (connection && typeof connection.release === 'function') {
            connection.release();
        }
    }
});

/**
 * POST /api/fishing/buy-gear
 * Tiện ích mua nhanh Cần câu hoặc Mồi câu ngay tại bờ hồ
 */
router.post('/buy-gear', verifyGameToken, async (req, res) => {
    const { psid, thread_id } = req.gameSession;
    const { itemKey } = req.body;

    if (!itemKey) {
        return res.status(400).json({ success: false, message: 'Thiếu mã vật phẩm cần mua.' });
    }

    let connection;

    try {
        connection = await getConnection();

        // 1. Kiểm tra vật phẩm trong shop_items
        const [itemRows] = await connection.execute(
            `SELECT * FROM shop_items WHERE item_key = ? AND type IN ('fishing_rod', 'fishing_bait')`,
            [String(itemKey)]
        );

        if (itemRows.length === 0) {
            return res.status(400).json({ success: false, message: 'Vật phẩm không tồn tại trong Cửa hàng câu cá.' });
        }

        const item = itemRows[0];

        // 2. Kiểm tra số dư người dùng
        const [userRows] = await connection.execute(
            `SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?`,
            [String(thread_id), String(psid)]
        );

        const currentCredits = userRows.length > 0 ? (parseInt(userRows[0].credits, 10) || 0) : 0;
        if (currentCredits < item.price) {
            return res.status(400).json({
                success: false,
                message: `Bạn không đủ tiền mua ${item.name}! Cần ${item.price.toLocaleString('vi-VN')} Xu (Hiện có: ${currentCredits.toLocaleString('vi-VN')} Xu).`
            });
        }

        // 3. Trừ tiền và thêm vào user_inventory
        await connection.beginTransaction();

        try {
            await connection.execute(
                `UPDATE messenger_users SET credits = credits - ? WHERE thread_id = ? AND psid = ?`,
                [item.price, String(thread_id), String(psid)]
            );

            await connection.execute(
                `INSERT INTO user_inventory (thread_id, psid, item_key, uses_left) 
                 VALUES (?, ?, ?, ?) 
                 ON CONFLICT(thread_id, psid, item_key) DO UPDATE SET uses_left = uses_left + excluded.uses_left`,
                [String(thread_id), String(psid), item.item_key, item.uses]
            );

            const [updatedUser] = await connection.execute(
                `SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?`,
                [String(thread_id), String(psid)]
            );

            await connection.commit();

            const newBalance = updatedUser.length > 0 ? (parseInt(updatedUser[0].credits, 10) || 0) : 0;

            return res.json({
                success: true,
                message: `Đã mua thành công ${item.name} (${item.uses} lượt)!`,
                newBalance,
                item: {
                    item_key: item.item_key,
                    name: item.name,
                    type: item.type,
                    uses_left: item.uses,
                    effect_value: item.effect_value
                }
            });

        } catch (txErr) {
            await connection.rollback();
            throw txErr;
        }

    } catch (err) {
        console.error('❌ [Fishing API] Lỗi POST /buy-gear:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi máy chủ khi mua dụng cụ: ' + err.message
        });
    } finally {
        if (connection && typeof connection.release === 'function') {
            connection.release();
        }
    }
});

// =========================================================================
// MULTIPLAYER REAL-TIME SSE & BUBBLE BRAG (BONG BÓNG THOẠI & PHÒNG HỒ CÂU)
// =========================================================================

/**
 * GET /api/fishing/stream
 * Server-Sent Events (SSE) đồng bộ danh sách cần thủ và bong bóng thoại
 */
router.get('/stream', verifyGameToken, async (req, res) => {
    const { psid, thread_id } = req.gameSession;
    const threadKey = String(thread_id);
    const userPsid = String(psid);

    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
    });

    res.write(': connected\n\n');

    let userName = 'Cần thủ';
    let userAvatar = null;
    let connection;
    try {
        connection = await getConnection();
        const [uRows] = await connection.execute(
            `SELECT name FROM messenger_users WHERE thread_id = ? AND psid = ?`,
            [threadKey, userPsid]
        );
        if (uRows.length > 0 && uRows[0].name) {
            userName = uRows[0].name;
        }
    } catch (e) {
        // Fallback
    } finally {
        if (connection && typeof connection.release === 'function') connection.release();
    }

    if (!fishingRooms.has(threadKey)) {
        fishingRooms.set(threadKey, new Map());
    }
    const room = fishingRooms.get(threadKey);

    // Lưu player vào room
    room.set(userPsid, {
        psid: userPsid,
        name: userName,
        avatar: userAvatar,
        status: 'idle',
        sseRes: res
    });

    // 1. Gửi ROOM_PLAYERS cho người vừa kết nối
    const playersList = Array.from(room.values()).map(p => ({
        psid: p.psid,
        name: p.name,
        avatar: p.avatar,
        status: p.status
    }));
    res.write(`data: ${JSON.stringify({ type: 'ROOM_PLAYERS', players: playersList })}\n\n`);

    // 2. Broadcast PLAYER_JOIN cho mọi người còn lại
    broadcastToRoom(threadKey, {
        type: 'PLAYER_JOIN',
        player: {
            psid: userPsid,
            name: userName,
            avatar: userAvatar,
            status: 'idle'
        }
    });

    // Heartbeat giữ kết nối 25s
    const pingInterval = setInterval(() => {
        try {
            res.write(': ping\n\n');
        } catch (e) {
            clearInterval(pingInterval);
        }
    }, 25000);

    req.on('close', () => {
        clearInterval(pingInterval);
        if (fishingRooms.has(threadKey)) {
            const currentRoom = fishingRooms.get(threadKey);
            // Chỉ xóa khi kết nối đóng chính là tab mới nhất của người chơi này
            if (currentRoom.get(userPsid)?.sseRes === res) {
                currentRoom.delete(userPsid);
                if (currentRoom.size === 0) {
                    fishingRooms.delete(threadKey);
                } else {
                    broadcastToRoom(threadKey, {
                        type: 'PLAYER_LEAVE',
                        psid: userPsid
                    });
                }
            }
        }
    });
});

/**
 * POST /api/fishing/brag
 * Khoe thành tích bắt cá lên phòng câu chung của nhóm
 */
router.post('/brag', verifyGameToken, async (req, res) => {
    const { psid, thread_id } = req.gameSession;
    const { fishName, rarity, price, isKing, sizeCm } = req.body;

    if (!fishName) {
        return res.status(400).json({ success: false, message: 'Thiếu thông tin cá để khoe.' });
    }

    let connection;
    try {
        connection = await getConnection();

        const [userRows] = await connection.execute(
            `SELECT name FROM messenger_users WHERE thread_id = ? AND psid = ?`,
            [String(thread_id), String(psid)]
        );

        const safeFishName = String(fishName).trim().slice(0, 60);
        const userName = (userRows.length > 0 && userRows[0].name) ? userRows[0].name : 'Cần thủ';
        const formattedPrice = Number(price || 0).toLocaleString('vi-VN');

        const bubbleText = isKing
            ? `👑 Kỷ lục! Bắt được ${safeFishName} (${formattedPrice} Xu)!`
            : `✨ Vừa giật được ${safeFishName} (${formattedPrice} Xu)!`;

        broadcastToRoom(thread_id, {
            type: 'SPEECH_BUBBLE',
            bubbleType: 'flex',
            psid: String(psid),
            userName,
            fishName: safeFishName,
            rarity: String(rarity || 'Thường').slice(0, 30),
            price: Number(price || 0),
            isKing: Boolean(isKing),
            sizeCm: sizeCm || null,
            text: bubbleText,
            timestamp: Date.now()
        });

        return res.json({
            success: true,
            message: 'Đã khoe chiến tích thành công!'
        });

    } catch (err) {
        console.error('❌ [Fishing API] Lỗi POST /brag:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi khi khoe chiến tích: ' + err.message
        });
    } finally {
        if (connection && typeof connection.release === 'function') {
            connection.release();
        }
    }
});

/**
 * POST /api/fishing/taunt
 * Cà khịa / Tương tác nhanh bằng emoji với các cần thủ khác trên bờ hồ
 */
router.post('/taunt', verifyGameToken, async (req, res) => {
    const { psid, thread_id } = req.gameSession;
    const { emoji, text } = req.body;

    if (!emoji && !text) {
        return res.status(400).json({ success: false, message: 'Thiếu nội dung cảm xúc.' });
    }

    let connection;
    try {
        connection = await getConnection();
        const [userRows] = await connection.execute(
            `SELECT name FROM messenger_users WHERE thread_id = ? AND psid = ?`,
            [String(thread_id), String(psid)]
        );

        const userName = (userRows.length > 0 && userRows[0].name) ? userRows[0].name : 'Cần thủ';
        const safeEmoji = String(emoji || '💬').trim().slice(0, 12);
        const bubbleText = String(text || safeEmoji).trim().slice(0, 80);

        broadcastToRoom(thread_id, {
            type: 'SPEECH_BUBBLE',
            bubbleType: 'taunt',
            psid: String(psid),
            userName,
            emoji: safeEmoji,
            text: bubbleText,
            timestamp: Date.now()
        });

        return res.json({
            success: true,
            message: 'Đã thả biểu cảm thành công!'
        });

    } catch (err) {
        console.error('❌ [Fishing API] Lỗi POST /taunt:', err);
        return res.status(500).json({
            success: false,
            message: 'Lỗi khi thả biểu cảm: ' + err.message
        });
    } finally {
        if (connection && typeof connection.release === 'function') {
            connection.release();
        }
    }
});

module.exports = router;
