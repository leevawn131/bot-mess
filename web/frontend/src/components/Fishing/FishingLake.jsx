import React, { useState, useEffect, useRef } from 'react';
import { useGame } from '../../context/GameContext';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../api/client';
import FishCatchModal from './FishCatchModal';
import FishBasketDrawer from './FishBasketDrawer';
import { 
    Zap, 
    Clock, 
    Sparkles, 
    X,
    Radio
} from 'lucide-react';

export default function FishingLake({ onClose }) {
    const { profile, updateBalance, updateEnergy } = useGame();
    const { gameToken } = useAuth();
    const token = gameToken || localStorage.getItem('darkwin_game_session_token');
    const castTimerRef = useRef(null);

    const [statusData, setStatusData] = useState(null);
    const [loadingStatus, setLoadingStatus] = useState(true);
    const [cooldownLeft, setCooldownLeft] = useState(0);

    // Trạng thái quăng cần
    const [isCasting, setIsCasting] = useState(false);
    const [catchResult, setCatchResult] = useState(null);
    const [isBasketOpen, setIsBasketOpen] = useState(false);
    const [isShopModalOpen, setIsShopModalOpen] = useState(false);
    const [toastMsg, setToastMsg] = useState(null);
    const [buyingGear, setBuyingGear] = useState(false);

    // Multiplayer Real-time State: Cần thủ trên bến tàu & Bong bóng thoại
    const [roomPlayers, setRoomPlayers] = useState([]);
    const [activeBubbles, setActiveBubbles] = useState([]);

    // Tải trạng thái hồ câu
    const fetchStatus = async () => {
        if (!token) return;
        try {
            const res = await api.getFishingStatus(token);
            if (res.success) {
                setStatusData(res);
                setCooldownLeft(res.cooldownSeconds || 0);
                if (res.energy !== undefined) {
                    updateEnergy(res.energy, res.maxEnergy);
                }
            }
        } catch (err) {
            console.error('Lỗi tải trạng thái hồ câu:', err);
        } finally {
            setLoadingStatus(false);
        }
    };

    useEffect(() => {
        fetchStatus();
        return () => {
            if (castTimerRef.current) clearTimeout(castTimerRef.current);
        };
    }, [token]);

    // Lắng nghe SSE real-time stream cho phòng hồ câu (Multiplayer Angler Dock)
    useEffect(() => {
        if (!token) return;

        let es = null;
        try {
            const streamUrl = `/api/fishing/stream?token=${encodeURIComponent(token)}`;
            es = new EventSource(streamUrl);

            es.onmessage = (event) => {
                try {
                    const data = JSON.parse(event.data);

                    // 1. Danh sách người chơi trong phòng
                    if (data.type === 'ROOM_PLAYERS') {
                        setRoomPlayers(data.players || []);
                    }

                    // 2. Người chơi mới tham gia
                    if (data.type === 'PLAYER_JOIN' && data.player) {
                        setRoomPlayers(prev => {
                            if (prev.some(p => p.psid === data.player.psid)) return prev;
                            return [...prev, data.player];
                        });
                    }

                    // 3. Người chơi rời phòng
                    if (data.type === 'PLAYER_LEAVE' && data.psid) {
                        setRoomPlayers(prev => prev.filter(p => p.psid !== data.psid));
                        setActiveBubbles(prev => prev.filter(b => b.psid !== data.psid));
                    }

                    // 4. Trạng thái người chơi thay đổi (casting, snapped, trash, idle)
                    if (data.type === 'PLAYER_STATUS' && data.psid) {
                        setRoomPlayers(prev => prev.map(p => 
                            p.psid === data.psid ? { ...p, status: data.status } : p
                        ));
                    }

                    // 5. Bong bóng thoại Khoe cá hoặc Cà khịa (SPEECH_BUBBLE)
                    if (data.type === 'SPEECH_BUBBLE' || data.type === 'BUBBLE') {
                        const bubbleId = Date.now() + Math.random();
                        const newBubble = {
                            id: bubbleId,
                            psid: data.psid,
                            userName: data.userName,
                            text: data.text,
                            bubbleType: data.bubbleType || 'flex',
                            emoji: data.emoji,
                            isKing: data.isKing
                        };

                        setActiveBubbles(prev => [...prev.filter(b => b.psid !== data.psid), newBubble]);

                        // Tự động biến mất sau 4.5 giây
                        setTimeout(() => {
                            setActiveBubbles(prev => prev.filter(b => b.id !== bubbleId));
                        }, 4500);
                    }
                } catch (err) {
                    // Bỏ qua lỗi parse
                }
            };
        } catch (err) {
            console.error('Lỗi khởi tạo SSE fishing stream:', err);
        }

        return () => {
            if (es) es.close();
        };
    }, [token]);

    // Đếm ngược Cooldown 45s
    useEffect(() => {
        if (cooldownLeft <= 0) return;
        const timer = setInterval(() => {
            setCooldownLeft(prev => Math.max(0, prev - 1));
        }, 1000);
        return () => clearInterval(timer);
    }, [cooldownLeft]);

    // Quăng cần câu
    const handleCast = async () => {
        if (isCasting || cooldownLeft > 0 || !token) return;

        if (!statusData?.rod) {
            setToastMsg('❌ Bạn chưa có Cần câu! Hãy bấm mua cần bên dưới.');
            setIsShopModalOpen(true);
            return;
        }

        if (!statusData?.bait) {
            setToastMsg('❌ Bạn đã hết Mồi câu! Hãy bấm mua mồi bên dưới.');
            setIsShopModalOpen(true);
            return;
        }

        const energy = profile?.energy ?? statusData?.energy ?? 100;
        if (energy < 8) {
            setToastMsg('❌ Không đủ 8 thể lực để quăng cần!');
            return;
        }

        setIsCasting(true);
        setToastMsg(null);

        // Chuyển trạng thái avatar của chính mình trên bến tàu sang casting
        if (profile?.psid) {
            setRoomPlayers(prev => prev.map(p => 
                p.psid === String(profile.psid) ? { ...p, status: 'casting' } : p
            ));
        }

        // Hiệu ứng phao giật và canh cá cắn câu trong 1.5s
        castTimerRef.current = setTimeout(async () => {
            try {
                const res = await api.castFishing(token);
                setCatchResult(res);

                // Cập nhật lượt dùng & đồng bộ thanh thể lực Header
                setStatusData(prev => ({
                    ...prev,
                    rod: res.rod,
                    bait: res.bait,
                    basketCount: (prev?.basketCount || 0) + (res.status === 'fish' || res.status === 'trash' ? 1 : 0),
                    energy: res.energy
                }));
                if (res.energy !== undefined) {
                    updateEnergy(res.energy, statusData?.maxEnergy);
                }

                // Nếu vớt được rương báu -> cập nhật số dư
                if (res.status === 'treasure' && res.goldBonus) {
                    const currentBal = profile?.credits ?? 0;
                    updateBalance(currentBal + res.goldBonus);
                }

                // Kích hoạt cooldown 45s
                setCooldownLeft(45);
            } catch (err) {
                const errData = err.data || err.response?.data || {};
                setToastMsg(errData.message || err.message || 'Lỗi khi quăng cần câu.');
                if (errData.status === 'missing_rod' || errData.status === 'missing_bait') {
                    setIsShopModalOpen(true);
                }
            } finally {
                setIsCasting(false);
                // Reset avatar status của chính mình
                if (profile?.psid) {
                    setRoomPlayers(prev => prev.map(p => 
                        p.psid === String(profile.psid) ? { ...p, status: 'idle' } : p
                    ));
                }
            }
        }, 1500);
    };

    // Mua nhanh Cần / Mồi tại bờ hồ
    const handleBuyGear = async (itemKey) => {
        if (buyingGear || !token) return;
        setBuyingGear(true);
        try {
            const res = await api.buyFishingGear(itemKey, token);
            if (res.success) {
                setToastMsg(res.message);
                if (res.newBalance !== undefined) {
                    updateBalance(res.newBalance);
                }
                fetchStatus();
                setIsShopModalOpen(false);
            } else {
                setToastMsg(res.message);
            }
        } catch (err) {
            setToastMsg(err.message || 'Lỗi khi mua dụng cụ câu cá.');
        } finally {
            setBuyingGear(false);
        }
    };

    // Gửi Cà khịa nhanh qua SSE
    const handleTaunt = async (emoji, text) => {
        if (!token) return;

        // Cập nhật lạc quan (Optimistic update) để phản hồi tức thì 0ms trên client
        const myPsid = profile?.psid;
        if (myPsid) {
            const bubbleId = Date.now() + Math.random();
            const optimisticBubble = {
                id: bubbleId,
                psid: myPsid,
                userName: profile?.name || 'Bạn',
                text,
                bubbleType: 'taunt',
                emoji,
                isKing: false
            };
            setActiveBubbles(prev => [...prev.filter(b => b.psid !== myPsid), optimisticBubble]);
            setTimeout(() => {
                setActiveBubbles(prev => prev.filter(b => b.id !== bubbleId));
            }, 4500);
        }

        try {
            await api.tauntFishing({ emoji, text }, token);
        } catch (err) {
            console.error('Lỗi khi thả biểu cảm:', err);
        }
    };

    if (loadingStatus) {
        return (
            <div className="py-16 text-center space-y-3">
                <div className="w-10 h-10 border-2 border-cyan-400 border-t-transparent rounded-full animate-spin mx-auto" />
                <p className="font-mono text-xs text-cyan-300">Đang khởi tạo khung nhìn hồ câu Cyberpunk...</p>
            </div>
        );
    }

    const currentEnergy = profile?.energy ?? statusData?.energy ?? 100;
    const maxEnergy = profile?.max_energy ?? statusData?.maxEnergy ?? 100;
    const currentCredits = profile?.credits ?? 0;
    const rod = statusData?.rod;
    const bait = statusData?.bait;
    const basketCount = statusData?.basketCount || 0;
    const shopGear = statusData?.shopGear || [];

    // Lấy tin nhắn chat/cà khịa mới nhất để cho nổi hẳn lên trung tâm mặt hồ
    const latestBubble = activeBubbles.length > 0 ? activeBubbles[activeBubbles.length - 1] : null;

    return (
        <div className="space-y-3 animate-in fade-in duration-200 select-none pb-2">

            {/* Toast Thông Báo */}
            {toastMsg && (
                <div className="p-2.5 rounded-xl bg-cyan-950/90 border border-cyan-500/70 text-cyan-200 text-xs text-center font-medium shadow-lg animate-in slide-in-from-top flex items-center justify-between">
                    <span>{toastMsg}</span>
                    <button onClick={() => setToastMsg(null)} className="ml-2 text-slate-400 hover:text-white">
                        <X className="w-4 h-4" />
                    </button>
                </div>
            )}

            {/* ========================================================================= */}
            {/* KHUNG MÀN HÌNH GAME LIỀN KHỐI DUY NHẤT (SINGLE IMMERSIVE GAME VIEWPORT)    */}
            {/* ========================================================================= */}
            <div className="w-full rounded-3xl overflow-hidden border border-cyan-500/30 bg-[#070b14] relative shadow-[0_0_30px_rgba(6,182,212,0.15)] flex flex-col">

                {/* TẦNG 1: THANH HUD ĐỈNH (TOP HUD BAR - KÍNH MỜ) */}
                <div className="relative z-30 px-3.5 pt-3 pb-1 flex items-center justify-between bg-gradient-to-b from-black/85 via-black/50 to-transparent">
                    {/* Trái: Chip Thể Lực */}
                    <div className="flex items-center space-x-1 px-2.5 py-1 rounded-full bg-black/60 border border-cyan-500/40 text-[11px] font-mono text-cyan-300 backdrop-blur-md shadow-sm">
                        <Zap className="w-3.5 h-3.5 text-cyan-400" />
                        <span>{currentEnergy}/{maxEnergy}⚡</span>
                    </div>

                    {/* Giữa: Badge Trạng Thái Phòng */}
                    <div className="flex items-center space-x-1.5 px-3 py-1 rounded-full bg-emerald-950/70 border border-emerald-500/40 text-[10px] font-mono text-emerald-300 backdrop-blur-md shadow-sm">
                        <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                        <span>{roomPlayers.length || 1} Cần thủ online</span>
                    </div>

                    {/* Phải: Nút mở Giỏ Cá */}
                    <button
                        onClick={() => setIsBasketOpen(true)}
                        className="flex items-center space-x-1 px-3 py-1 rounded-full bg-gradient-to-r from-amber-500/20 to-yellow-500/20 hover:from-amber-500/30 hover:to-yellow-500/30 border border-amber-400/50 text-amber-300 text-xs font-mono font-bold backdrop-blur-md active:scale-95 transition-all shadow-md"
                    >
                        <span>🎒 Giỏ cá ({basketCount})</span>
                    </button>
                </div>

                {/* TẦNG 2: BẾN TÀU MINI (COMPACT DOCK AVATARS) */}
                <div className="relative z-30 px-3 pt-9 pb-2 flex items-center space-x-3 overflow-x-auto scrollbar-none min-h-[82px] bg-gradient-to-b from-black/50 via-black/20 to-transparent">
                    {roomPlayers.length === 0 ? (
                        <div className="text-[10px] font-mono text-slate-500 w-full text-center py-1">
                            Đang kết nối vào bến tàu...
                        </div>
                    ) : (
                        roomPlayers.map((player, idx) => {
                            const playerBubble = activeBubbles.find(b => b.psid === player.psid);
                            const isMe = String(player.psid) === String(profile?.psid);

                            // Căn lề an toàn chống tràn mép card làm mất chữ
                            const isFirst = idx === 0;
                            const isLast = idx === roomPlayers.length - 1 && roomPlayers.length > 2;

                            const bubblePosClass = isFirst
                                ? 'left-0 translate-x-0'
                                : isLast
                                    ? 'right-0 translate-x-0'
                                    : 'left-1/2 -translate-x-1/2';

                            const arrowPosClass = isFirst
                                ? 'left-4'
                                : isLast
                                    ? 'right-4'
                                    : 'left-1/2 -translate-x-1/2';

                            return (
                                <div key={player.psid} className="relative flex flex-col items-center flex-shrink-0 group">
                                    {/* Bong bóng thoại trên đầu Avatar */}
                                    {playerBubble && (
                                        <div className={`absolute top-0 -translate-y-full z-50 px-2.5 py-1 rounded-xl text-center shadow-2xl border animate-in zoom-in-95 duration-200 whitespace-nowrap pointer-events-none mb-1.5 ${bubblePosClass} ${
                                            playerBubble.isKing
                                                ? 'bg-amber-950/95 border-amber-400 text-amber-200 shadow-[0_0_18px_rgba(245,158,11,0.85)]'
                                                : playerBubble.bubbleType === 'taunt'
                                                    ? 'bg-cyan-950/95 border-cyan-400 text-cyan-200 shadow-[0_0_18px_rgba(6,182,212,0.85)]'
                                                    : 'bg-purple-950/95 border-purple-400 text-purple-200 shadow-[0_0_18px_rgba(168,85,247,0.85)]'
                                        }`}>
                                            <span className="font-orbitron font-bold text-[11px] block tracking-wide">
                                                {playerBubble.text}
                                            </span>
                                            <div className={`absolute -bottom-1 w-2 h-2 rotate-45 bg-inherit border-r border-b border-inherit ${arrowPosClass}`} />
                                        </div>
                                    )}

                                    {/* Avatar tròn viền Neon */}
                                    <div className="relative">
                                        <div className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-xs border-2 transition-all shadow-md ${
                                            isMe 
                                                ? 'border-cyan-400 shadow-glow-cyan bg-cyan-950/80 text-cyan-200' 
                                                : 'border-amber-400/60 bg-slate-900 text-amber-200'
                                        }`}>
                                            {player.avatar ? (
                                                <img src={player.avatar} alt={player.name} className="w-full h-full rounded-full object-cover" />
                                            ) : (
                                                player.name ? player.name.charAt(0).toUpperCase() : '🎣'
                                            )}
                                        </div>

                                        {/* Icon trạng thái thời gian thực */}
                                        {player.status === 'casting' && (
                                            <span className="absolute -top-1.5 -right-1 text-xs animate-bounce bg-amber-500 rounded-full p-0.5 shadow-md" title="Đang quăng cần">
                                                🎣
                                            </span>
                                        )}
                                        {player.status === 'snapped' && (
                                            <span className="absolute -top-1.5 -right-1 text-xs animate-ping bg-rose-600 rounded-full p-0.5 shadow-md" title="Đứt dây câu!">
                                                💥
                                            </span>
                                        )}
                                        {player.status === 'trash' && (
                                            <span className="absolute -top-1.5 -right-1 text-xs bg-slate-700 rounded-full p-0.5 shadow-md" title="Kéo trúng rác">
                                                🛞
                                            </span>
                                        )}
                                    </div>

                                    {/* Tên rút gọn */}
                                    <span className="text-[9px] font-mono text-slate-300 max-w-[50px] truncate mt-0.5">
                                        {isMe ? 'Bạn' : player.name}
                                    </span>
                                </div>
                            );
                        })
                    )}
                </div>

                {/* TẦNG 3: MẶT HỒ CÂU CHÍNH (MAIN WATER SURFACE) */}
                <div className="relative flex-1 min-h-[260px] h-64 sm:h-72 overflow-hidden flex flex-col justify-between">
                    {/* Ảnh Động Mặt Hồ Cyberpunk */}
                    <img 
                        src="/assets/fishing/cyber_lake.gif" 
                        alt="Cyberpunk Lake"
                        onError={(e) => {
                            e.target.onerror = null;
                            e.target.src = 'https://i.giphy.com/media/LqCqtg6pi5KfEbiGK7/giphy.gif';
                        }}
                        className="absolute inset-0 w-full h-full object-cover object-center transform scale-105"
                    />

                    {/* CRT Scanlines và Arcade Vignette */}
                    <div className="absolute inset-0 crt-overlay pointer-events-none z-10" />
                    <div className="absolute inset-0 cinematic-vignette pointer-events-none z-10" />
                    <div className="absolute inset-0 bg-gradient-to-t from-[#070b14] via-transparent to-black/30 pointer-events-none z-10" />

                    {/* ========================================================================= */}
                    {/* BANNER CÀ KHỊA NỔI BẬT TRUNG TÂM (PROMINENT FLOATING TAUNT POPUP)         */}
                    {/* ========================================================================= */}
                    {latestBubble && (
                        <div 
                            key={latestBubble.id}
                            className="absolute top-3 left-1/2 -translate-x-1/2 z-40 flex items-center space-x-2 px-4 py-2 rounded-2xl bg-black/90 backdrop-blur-md border shadow-2xl animate-in zoom-in-95 slide-in-from-top-3 duration-300 pointer-events-none max-w-[92%] transition-all"
                            style={{
                                borderColor: latestBubble.isKing 
                                    ? '#f59e0b' 
                                    : latestBubble.bubbleType === 'taunt' 
                                        ? '#06b6d4' 
                                        : '#a855f7',
                                boxShadow: latestBubble.isKing
                                    ? '0 0 25px rgba(245, 158, 11, 0.8), inset 0 0 10px rgba(245, 158, 11, 0.3)'
                                    : latestBubble.bubbleType === 'taunt'
                                        ? '0 0 20px rgba(6, 182, 212, 0.8), inset 0 0 10px rgba(6, 182, 212, 0.3)'
                                        : '0 0 20px rgba(168, 85, 247, 0.8), inset 0 0 10px rgba(168, 85, 247, 0.3)'
                            }}
                        >
                            <span className="text-lg animate-bounce flex-shrink-0">
                                {latestBubble.emoji || (latestBubble.bubbleType === 'flex' ? '👑' : '💬')}
                            </span>
                            <div className="flex items-center space-x-1.5 truncate font-mono text-xs">
                                <span className={`font-bold flex-shrink-0 ${
                                    latestBubble.isKing 
                                        ? 'text-amber-300' 
                                        : latestBubble.bubbleType === 'taunt' 
                                            ? 'text-cyan-300' 
                                            : 'text-purple-300'
                                }`}>
                                    {String(latestBubble.psid) === String(profile?.psid) ? 'Bạn' : latestBubble.userName}:
                                </span>
                                <span className="font-orbitron font-extrabold text-white tracking-wide truncate drop-shadow-md text-[13px]">
                                    {latestBubble.text}
                                </span>
                            </div>
                        </div>
                    )}

                    {/* Phao Câu Dạ Quang 3D Neon */}
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-20">
                        <div className={`relative flex flex-col items-center transition-all ${
                            isCasting ? 'animate-shake scale-125' : 'animate-bounce'
                        }`} style={{ animationDuration: isCasting ? '0.15s' : '2.5s' }}>
                            {/* Đỉnh ăng-ten phát sáng */}
                            <div className="w-1.5 h-1.5 rounded-full bg-white shadow-[0_0_10px_#ffffff] mb-[-2px] z-10" />
                            <div className="w-0.5 h-5 bg-gradient-to-b from-white to-amber-300 shadow-[0_0_5px_rgba(255,255,255,0.8)]" />
                            
                            {/* Thân phao câu 3D Neon Gradient */}
                            <div className="w-3.5 h-9 rounded-full bg-gradient-to-b from-rose-500 via-amber-400 to-cyan-400 shadow-[0_0_18px_rgba(244,63,94,0.9)] border border-white/50 relative overflow-hidden">
                                <div className="absolute top-1 left-0.5 w-1 h-3 rounded-full bg-white/40 blur-[0.5px]" />
                            </div>

                            {/* Vòng sóng nước lan tỏa dưới chân phao */}
                            <div className={`w-12 h-3.5 rounded-full border border-cyan-400/80 bg-cyan-500/20 mt-1 transition-all ${
                                isCasting ? 'animate-ping scale-150 border-amber-400' : 'animate-ping'
                            }`} style={{ animationDuration: isCasting ? '0.8s' : '2s' }} />

                            {/* Hiệu ứng bọt nước xoáy khi cá cắn */}
                            {isCasting && (
                                <span className="text-2xl animate-spin absolute -top-8 text-amber-300 drop-shadow-lg">
                                    🌊
                                </span>
                            )}
                        </div>
                    </div>

                    {/* Thanh Cà Khịa Nhanh (Floating Quick Taunt Pill) */}
                    <div className="absolute bottom-3 left-3 z-30 flex items-center space-x-1.5 bg-black/70 backdrop-blur-md border border-cyan-500/30 px-2.5 py-1 rounded-full shadow-[0_0_15px_rgba(6,182,212,0.25)]">
                        <span className="text-[10px] font-mono text-cyan-400/80 mr-0.5 flex items-center">
                            💬
                        </span>
                        {[
                            { emoji: '😆', label: 'Hahaha', text: '😆 Hahaha!' },
                            { emoji: '🤡', label: 'Non', text: '🤡 Non quá!' },
                            { emoji: '💸', label: 'Tiền về', text: '💸 Tiền về!' },
                            { emoji: '🔥', label: 'Đỉnh', text: '🔥 Đỉnh chóp!' }
                        ].map((item) => (
                            <button
                                key={item.emoji}
                                onClick={() => handleTaunt(item.emoji, item.text)}
                                className="px-2 py-1 flex items-center space-x-1 rounded-full bg-white/5 hover:bg-cyan-500/20 active:scale-90 transition-all text-xs border border-transparent hover:border-cyan-400/40"
                                title={item.text}
                            >
                                <span>{item.emoji}</span>
                                <span className="text-[10px] font-mono font-bold text-slate-300 hover:text-white hidden sm:inline">
                                    {item.label}
                                </span>
                            </button>
                        ))}
                    </div>
                </div>

                {/* TẦNG 4: BẢNG ĐIỀU KHIỂN & NÚT QUĂNG CẦN (BOTTOM CONTROLLER) */}
                <div className="relative z-30 p-3.5 bg-gradient-to-t from-[#060b14] via-[#080f1e] to-black/80 border-t border-cyan-500/20 space-y-2.5">
                    {/* Hàng trên: 2 Chip hiển thị trang bị dạng viên thuốc */}
                    <div className="grid grid-cols-2 gap-2">
                        {/* Chip Cần câu */}
                        <div 
                            onClick={() => setIsShopModalOpen(true)}
                            className="cursor-pointer group bg-black/50 hover:bg-cyan-950/40 backdrop-blur-md px-3 py-2 rounded-2xl border border-cyan-900/50 hover:border-cyan-400/50 flex items-center justify-between transition-all shadow-inner"
                        >
                            <div className="flex items-center space-x-1.5 min-w-0">
                                <span className="text-base flex-shrink-0">🎣</span>
                                <div className="truncate">
                                    <span className="text-[11px] font-bold text-slate-200 group-hover:text-cyan-300 block truncate">
                                        {rod ? rod.name : 'Chưa Có Cần'}
                                    </span>
                                </div>
                            </div>
                            <span className="text-[10px] font-mono text-cyan-400 bg-cyan-950/60 px-2 py-0.5 rounded-full border border-cyan-500/30 flex-shrink-0 ml-1">
                                {rod ? `${rod.uses_left} lượt` : '+ Mua'}
                            </span>
                        </div>

                        {/* Chip Mồi câu */}
                        <div 
                            onClick={() => setIsShopModalOpen(true)}
                            className="cursor-pointer group bg-black/50 hover:bg-cyan-950/40 backdrop-blur-md px-3 py-2 rounded-2xl border border-cyan-900/50 hover:border-cyan-400/50 flex items-center justify-between transition-all shadow-inner"
                        >
                            <div className="flex items-center space-x-1.5 min-w-0">
                                <span className="text-base flex-shrink-0">🪱</span>
                                <div className="truncate">
                                    <span className="text-[11px] font-bold text-slate-200 group-hover:text-cyan-300 block truncate">
                                        {bait ? bait.name : 'Hết Mồi Câu'}
                                    </span>
                                </div>
                            </div>
                            <span className="text-[10px] font-mono text-cyan-400 bg-cyan-950/60 px-2 py-0.5 rounded-full border border-cyan-500/30 flex-shrink-0 ml-1">
                                {bait ? `${bait.uses_left} lượt` : '+ Mua'}
                            </span>
                        </div>
                    </div>

                    {/* Hàng dưới: Nút Quăng Cần To Bản */}
                    <button
                        onClick={handleCast}
                        disabled={isCasting || cooldownLeft > 0 || currentEnergy < 8 || !rod || !bait}
                        className={`w-full py-3.5 rounded-2xl font-orbitron font-extrabold text-sm uppercase tracking-wider flex items-center justify-center space-x-2 transition-all shadow-xl active:scale-[0.98] ${
                            isCasting
                                ? 'bg-amber-600 text-white border border-amber-400 shadow-glow-amber animate-pulse'
                                : cooldownLeft > 0
                                    ? 'bg-slate-800 text-slate-400 border border-white/10 cursor-not-allowed'
                                    : currentEnergy < 8
                                        ? 'bg-slate-800 text-slate-500 border border-white/10 cursor-not-allowed'
                                        : !rod || !bait
                                            ? 'bg-rose-950/70 text-rose-300 border border-rose-500/40 hover:bg-rose-900/70'
                                            : 'bg-gradient-to-r from-cyan-500 via-teal-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-white border border-cyan-300/60 shadow-glow-cyan'
                        }`}
                    >
                        {isCasting ? (
                            <span className="flex items-center space-x-2">
                                <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                <span>ĐANG CANH CÁ CẮN PHAO...</span>
                            </span>
                        ) : cooldownLeft > 0 ? (
                            <span className="flex items-center space-x-1.5">
                                <Clock className="w-4 h-4 text-cyan-400 animate-spin" style={{ animationDuration: '4s' }} />
                                <span>NGHỈ TAY ({cooldownLeft}S)</span>
                            </span>
                        ) : currentEnergy < 8 ? (
                            <span>KHÔNG ĐỦ 8 THỂ LỰC</span>
                        ) : !rod ? (
                            <span>CHƯA CÓ CẦN CÂU (BẤM MUA NGAY)</span>
                        ) : !bait ? (
                            <span>HẾT MỒI CÂU (BẤM MUA NGAY)</span>
                        ) : (
                            <span className="flex items-center space-x-2">
                                <Sparkles className="w-4 h-4 text-amber-300" />
                                <span>QUĂNG CẦN CÂU CÁ (-8 ⚡)</span>
                            </span>
                        )}
                    </button>
                </div>

            </div>

            {/* ============================================================= */}
            {/* MODAL MUA NHANH DỤNG CỤ CÂU CÁ (QUICK SHOP)                   */}
            {/* ============================================================= */}
            {isShopModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                    <div 
                        onClick={() => setIsShopModalOpen(false)}
                        className="fixed inset-0 bg-black/80 backdrop-blur-sm"
                    />

                    <div className="relative w-full max-w-sm rounded-3xl bg-[#0b1322] border border-cyan-500/40 p-5 z-10 select-none shadow-2xl animate-in zoom-in-95 duration-200">
                        <div className="flex items-center justify-between pb-3 border-b border-white/10 mb-3">
                            <div>
                                <h3 className="font-orbitron font-bold text-sm text-slate-100 uppercase">
                                    CỬA HÀNG DỤNG CỤ CÂU
                                </h3>
                                <p className="text-[10px] text-slate-400 font-mono">
                                    VÍ: {currentCredits.toLocaleString('vi-VN')} XU
                                </p>
                            </div>
                            <button 
                                onClick={() => setIsShopModalOpen(false)}
                                className="p-1 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                            {shopGear.map(item => (
                                <div 
                                    key={item.item_key}
                                    className="p-2.5 rounded-2xl bg-slate-950/80 border border-white/10 flex items-center justify-between"
                                >
                                    <div>
                                        <div className="flex items-center space-x-1.5">
                                            <span className="text-base">{item.type === 'fishing_rod' ? '🎣' : '🪱'}</span>
                                            <span className="font-bold text-xs text-slate-200">{item.name}</span>
                                        </div>
                                        <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                                            {item.uses} lượt • {item.effect_value > 0 ? `+${item.effect_value}% may mắn` : 'Cơ bản'}
                                        </div>
                                    </div>

                                    <button
                                        onClick={() => handleBuyGear(item.item_key)}
                                        disabled={buyingGear || currentCredits < item.price}
                                        className={`px-3 py-1.5 rounded-xl font-orbitron font-bold text-[10px] active:scale-95 transition-all ${
                                            currentCredits < item.price 
                                                ? 'bg-slate-800 text-slate-500 cursor-not-allowed'
                                                : 'bg-cyan-600 hover:bg-cyan-500 text-white shadow-md'
                                        }`}
                                    >
                                        {item.price.toLocaleString('vi-VN')} Xu
                                    </button>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            )}

            {/* Modal Thẻ Bài Khi Bắt Được Cá */}
            {catchResult && (
                <FishCatchModal 
                    result={catchResult}
                    onClose={() => setCatchResult(null)}
                    onBragSuccess={() => {
                        setToastMsg('📢 Đã khoe chiến tích câu cá lên bờ hồ!');
                        setTimeout(() => setToastMsg(null), 4000);
                    }}
                />
            )}

            {/* Drawer Giỏ Cá */}
            <FishBasketDrawer 
                isOpen={isBasketOpen}
                onClose={() => setIsBasketOpen(false)}
                onFishSold={() => fetchStatus()}
            />

        </div>
    );
}
