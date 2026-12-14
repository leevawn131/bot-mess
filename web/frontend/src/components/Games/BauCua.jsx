import React, { useState, useEffect, useRef } from 'react';
import { useGame } from '../../context/GameContext';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../api/client';
import LiveRoomChat from './LiveRoomChat';
import { 
    Coins, 
    Sparkles, 
    Flame, 
    AlertCircle, 
    RotateCcw, 
    CheckCircle2,
    XCircle,
    Lock,
    Users,
    TrendingUp
} from 'lucide-react';

const MASCOTS = [
    { key: 'bau', name: 'Bầu', icon: '🍐', color: 'from-emerald-500/20 to-teal-500/10 border-emerald-500/30' },
    { key: 'cua', name: 'Cua', icon: '🦀', color: 'from-rose-500/20 to-red-500/10 border-rose-500/30' },
    { key: 'tom', name: 'Tôm', icon: '🦐', color: 'from-amber-500/20 to-orange-500/10 border-amber-500/30' },
    { key: 'ca', name: 'Cá', icon: '🐟', color: 'from-cyan-500/20 to-blue-500/10 border-cyan-500/30' },
    { key: 'ga', name: 'Gà', icon: '🐓', color: 'from-yellow-500/20 to-amber-500/10 border-yellow-500/30' },
    { key: 'nai', name: 'Nai', icon: '🦌', color: 'from-purple-500/20 to-indigo-500/10 border-purple-500/30' }
];

export default function BauCua() {
    const { profile, updateBalance } = useGame();
    const { gameToken } = useAuth();

    // State phòng chơi qua SSE
    const [sessionID, setSessionID] = useState('000000');
    const [phase, setPhase] = useState('WAITING_BETS'); // 'WAITING_BETS' | 'ROLLING' | 'SHOW_RESULT'
    const [timeLeft, setTimeLeft] = useState(45);
    const [totalPerMascot, setTotalPerMascot] = useState({
        bau: 0, cua: 0, tom: 0, ca: 0, ga: 0, nai: 0
    });
    const [roomBets, setRoomBets] = useState([]);
    const [rolledIcons, setRolledIcons] = useState(['🍐', '🦀', '🦐']);
    const [rolledKeys, setRolledKeys] = useState(['bau', 'cua', 'tom']);
    const [lastOutcome, setLastOutcome] = useState(null);
    const [history, setHistory] = useState([]);
    const [chatMessages, setChatMessages] = useState([]);

    // State cược của người dùng hiện tại
    const [selectedChip, setSelectedChip] = useState(5000);
    const [pendingBets, setPendingBets] = useState({}); // Các cửa vừa bấm chưa gửi
    const [myRoundBets, setMyRoundBets] = useState({}); // Các cửa đã gửi thành công trong phiên
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [errorMsg, setErrorMsg] = useState(null);

    const userCredits = profile?.credits ?? 0;
    const currentPsid = profile?.psid;
    const currentPsidRef = useRef(currentPsid);

    useEffect(() => {
        currentPsidRef.current = currentPsid;
    }, [currentPsid]);

    const CHIPS = [
        { label: '+1K', value: 1000 },
        { label: '+5K', value: 5000 },
        { label: '+20K', value: 20000 },
        { label: '+50K', value: 50000 },
        { label: '+100K', value: 100000 }
    ];

    const totalPendingAmount = Object.values(pendingBets).reduce((sum, val) => sum + (Number(val) || 0), 0);
    const totalMyRoundAmount = Object.values(myRoundBets).reduce((sum, val) => sum + (Number(val) || 0), 0);

    // Thiết lập kết nối Server-Sent Events (SSE)
    useEffect(() => {
        const token = gameToken || localStorage.getItem('darkwin_game_session_token');
        if (!token) return;

        const sseUrl = `/api/game/baucua/stream?token=${encodeURIComponent(token)}`;
        const eventSource = new EventSource(sseUrl);

        eventSource.addEventListener('init_room', (e) => {
            try {
                const data = JSON.parse(e.data);
                setSessionID(data.sessionID);
                setPhase(data.phase);
                setTimeLeft(data.timeLeft);
                if (data.totalPerMascot) setTotalPerMascot(data.totalPerMascot);
                if (data.bets) setRoomBets(data.bets);
                if (data.dice_icons) setRolledIcons(data.dice_icons);
                if (data.dice_keys) setRolledKeys(data.dice_keys);
                if (data.lastResult) setLastOutcome(data.lastResult);
                if (Array.isArray(data.history)) setHistory(data.history);
                if (Array.isArray(data.chatBuffer)) setChatMessages(data.chatBuffer);
            } catch (err) {
                console.error('[BauCua SSE Init Error]:', err);
            }
        });

        eventSource.addEventListener('tick', (e) => {
            try {
                const data = JSON.parse(e.data);
                setTimeLeft(data.timeLeft);
                setPhase(data.phase);
                if (data.sessionID) setSessionID(data.sessionID);
                if (data.totalPerMascot) setTotalPerMascot(data.totalPerMascot);
            } catch (_) {}
        });

        eventSource.addEventListener('new_bet', (e) => {
            try {
                const data = JSON.parse(e.data);
                if (data.totalPerMascot) setTotalPerMascot(data.totalPerMascot);
                if (data.bet) {
                    setRoomBets(prev => [data.bet, ...prev.slice(0, 29)]);
                }
            } catch (_) {}
        });

        eventSource.addEventListener('rolling', (e) => {
            try {
                const data = JSON.parse(e.data);
                setPhase('ROLLING');
                setTimeLeft(data.timeLeft || 5);
                setPendingBets({}); // Hủy cược chưa gửi khi khóa phiên
            } catch (_) {}
        });

        eventSource.addEventListener('round_result', (e) => {
            try {
                const data = JSON.parse(e.data);
                setPhase('SHOW_RESULT');
                setRolledIcons(data.dice_icons);
                setRolledKeys(data.dice_keys);
                setLastOutcome(data);

                // Cập nhật lịch sử
                setHistory(prev => [
                    ...prev.slice(-19),
                    {
                        sessionID: data.sessionID,
                        dice_keys: data.dice_keys,
                        dice_icons: data.dice_icons
                    }
                ]);

                // Kiểm tra xem bản thân có thắng không để cập nhật số dư
                const myPsid = currentPsidRef.current;
                if (myPsid) {
                    const myWin = data.winners?.find(w => String(w.psid) === String(myPsid));
                    if (myWin && myWin.newBalance !== undefined) {
                        updateBalance(myWin.newBalance);
                    }
                }
            } catch (err) {
                console.error('[BauCua SSE Result Error]:', err);
            }
        });

        eventSource.addEventListener('new_round', (e) => {
            try {
                const data = JSON.parse(e.data);
                setPhase('WAITING_BETS');
                setTimeLeft(data.timeLeft || 45);
                setSessionID(data.sessionID);
                setTotalPerMascot({ bau: 0, cua: 0, tom: 0, ca: 0, ga: 0, nai: 0 });
                setRoomBets([]);
                setPendingBets({});
                setMyRoundBets({});
                setLastOutcome(null);
            } catch (_) {}
        });

        eventSource.addEventListener('new_chat', (e) => {
            try {
                const msg = JSON.parse(e.data);
                setChatMessages(prev => [...prev.slice(-39), msg]);
            } catch (_) {}
        });

        return () => {
            eventSource.close();
        };
    }, [gameToken, updateBalance]);

    const isBetLocked = phase !== 'WAITING_BETS' || timeLeft <= 2;

    // Thêm tiền cược vào 1 linh vật khi click
    const handleAddBet = (mascotKey) => {
        if (isBetLocked) return;
        const currentPending = pendingBets[mascotKey] || 0;
        const nextTotal = totalPendingAmount + selectedChip;

        if (nextTotal > userCredits) {
            setErrorMsg('Số dư của bạn không đủ để cược thêm!');
            return;
        }

        setPendingBets(prev => ({
            ...prev,
            [mascotKey]: currentPending + selectedChip
        }));
        setErrorMsg(null);
    };

    // Xóa cược tạm của 1 linh vật
    const handleClearMascot = (e, mascotKey) => {
        e.stopPropagation();
        if (isBetLocked) return;
        setPendingBets(prev => {
            const next = { ...prev };
            delete next[mascotKey];
            return next;
        });
    };

    // Xóa toàn bộ cược tạm chưa gửi
    const handleClearAll = () => {
        if (isBetLocked) return;
        setPendingBets({});
        setErrorMsg(null);
    };

    // Gửi cược Bầu Cua vào phòng
    const handlePlaceBet = async () => {
        if (isSubmitting || isBetLocked) return;
        if (totalPendingAmount < 1000) {
            setErrorMsg('Vui lòng đặt cược ít nhất 1,000 xu vào các linh vật!');
            return;
        }
        if (totalPendingAmount > userCredits) {
            setErrorMsg('Số dư không đủ để đặt cược!');
            return;
        }

        const token = gameToken || localStorage.getItem('darkwin_game_session_token');
        if (!token) {
            setErrorMsg('Mất phiên làm việc. Vui lòng đăng nhập lại!');
            return;
        }

        setIsSubmitting(true);
        setErrorMsg(null);

        try {
            const res = await api.betBauCua(pendingBets, token);
            if (res.success) {
                // Cập nhật số tiền đã cược của phiên
                setMyRoundBets(prev => {
                    const merged = { ...prev };
                    for (const [k, v] of Object.entries(pendingBets)) {
                        merged[k] = (merged[k] || 0) + v;
                    }
                    return merged;
                });
                setPendingBets({});
                updateBalance(res.newBalance);
            } else {
                throw new Error(res.message || 'Lỗi đặt cược Bầu Cua!');
            }
        } catch (err) {
            setErrorMsg(err.message || 'Không thể đặt cược vào phòng Bầu Cua!');
        } finally {
            setIsSubmitting(false);
        }
    };

    // Gửi chat đúng vào phòng Bầu Cua
    const handleSendChat = async (message) => {
        const token = gameToken || localStorage.getItem('darkwin_game_session_token');
        if (!token) return;
        await api.sendChatMessage(message, token, 'baucua');
    };

    return (
        <div className="flex flex-col space-y-3 pb-24 animate-in fade-in duration-300">

            {/* 1. Thanh Soi Cầu & Thông Tin Phiên */}
            <div className="glass-panel rounded-2xl p-2.5 border border-white/10 flex items-center justify-between">
                <div className="flex items-center space-x-2 overflow-hidden flex-1 mr-2">
                    <span className="text-[10px] font-orbitron font-bold text-purple-400 bg-purple-950/60 px-2 py-0.5 rounded-full border border-purple-500/30 flex-shrink-0">
                        #{sessionID}
                    </span>
                    
                    <div className="flex items-center space-x-1.5 overflow-x-auto py-0.5 scrollbar-none">
                        {history.map((item, idx) => (
                            <div
                                key={idx}
                                title={`Phiên #${item.sessionID || idx}`}
                                className="px-1.5 py-0.5 rounded-full bg-white/5 border border-white/10 flex items-center space-x-0.5 text-xs flex-shrink-0"
                            >
                                {item.dice_icons?.map((ic, i) => (
                                    <span key={i}>{ic}</span>
                                ))}
                            </div>
                        ))}
                    </div>
                </div>

                <div className="flex items-center space-x-1 text-[11px] font-mono font-bold text-slate-300 flex-shrink-0">
                    <Users className="w-3.5 h-3.5 text-purple-400" />
                    <span>{roomBets.length}</span>
                </div>
            </div>

            {/* 2. Đĩa Bầu Cua Lắc & Đồng Hồ Đếm Ngược Đồng Bộ */}
            <div className="relative glass-panel rounded-3xl p-4 border border-white/10 shadow-2xl flex flex-col items-center justify-center overflow-hidden">
                <div className="absolute -top-10 -right-10 w-40 h-40 bg-purple-500/15 rounded-full blur-3xl pointer-events-none" />
                <div className="absolute -bottom-10 -left-10 w-40 h-40 bg-amber-500/15 rounded-full blur-3xl pointer-events-none" />

                {/* Cyber Bowl Circle */}
                <div className={`relative w-56 h-36 rounded-full bg-gradient-to-b from-[#1c1836] to-[#0e0c1f] border-4 flex items-center justify-center shadow-[inset_0_4px_20px_rgba(0,0,0,0.8),0_10px_30px_rgba(0,0,0,0.5)] transition-all ${
                    phase === 'ROLLING'
                        ? 'border-purple-400 shadow-glow-purple animate-shake scale-105'
                        : isBetLocked
                            ? 'border-rose-500/80 shadow-glow-rose'
                            : 'border-purple-500/40'
                }`}>
                    {/* Pha 1: Đang Nhận Cược (WAITING_BETS) */}
                    {phase === 'WAITING_BETS' && (
                        <div className="flex flex-col items-center justify-center space-y-1">
                            <div className={`text-4xl font-orbitron font-extrabold tracking-wider ${
                                timeLeft <= 5
                                    ? 'text-rose-500 animate-ping'
                                    : timeLeft <= 15
                                        ? 'text-amber-400'
                                        : 'text-purple-300'
                            }`}>
                                {timeLeft}
                            </div>
                            <span className={`text-[10px] font-mono uppercase tracking-wider font-bold ${
                                timeLeft <= 5 ? 'text-rose-400' : 'text-slate-400'
                            }`}>
                                {timeLeft <= 5 ? 'KHÓA CƯỢC' : 'ĐANG NHẬN CƯỢC'}
                            </span>
                        </div>
                    )}

                    {/* Pha 2: Lắc Đĩa (ROLLING) */}
                    {phase === 'ROLLING' && (
                        <div className="flex flex-col items-center justify-center space-y-2">
                            <div className="w-10 h-10 rounded-full bg-purple-500/20 border border-purple-400 flex items-center justify-center animate-spin">
                                <Flame className="w-5 h-5 text-purple-300" />
                            </div>
                            <span className="text-xs font-orbitron font-bold text-purple-300 animate-pulse">
                                ĐANG LẮC BẦU CUA...
                            </span>
                        </div>
                    )}

                    {/* Pha 3: Mở Bát (SHOW_RESULT) */}
                    {phase === 'SHOW_RESULT' && (
                        <div className="flex items-center space-x-2.5 text-3xl select-none z-10 filter drop-shadow-[0_4px_8px_rgba(0,0,0,0.6)] animate-in zoom-in-95 duration-200">
                            {rolledIcons.map((ic, i) => (
                                <div key={i} className="w-12 h-12 rounded-2xl bg-white/10 flex items-center justify-center border border-white/20 shadow-glow-purple">
                                    {ic}
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                {/* Outcome Toast Notification */}
                {lastOutcome && phase === 'SHOW_RESULT' && (
                    <div className="mt-3 w-full p-2.5 rounded-xl text-center text-xs font-semibold animate-in zoom-in-95 duration-200 bg-purple-950/80 border border-purple-500/50 text-purple-300 shadow-glow-purple">
                        {lastOutcome.message}
                    </div>
                )}
            </div>

            {/* 3. Thanh Chọn Mức Chip */}
            <div className="glass-panel rounded-2xl p-2.5 border border-white/10 flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-400 pl-1">Chọn chip:</span>
                <div className="flex items-center space-x-1.5">
                    {CHIPS.map((chip, idx) => (
                        <button
                            key={idx}
                            onClick={() => setSelectedChip(chip.value)}
                            disabled={isBetLocked}
                            className={`py-1 px-2 rounded-xl text-[10px] font-mono font-bold transition-all active:scale-95 disabled:opacity-50 ${
                                selectedChip === chip.value
                                    ? 'bg-purple-600 text-white shadow-glow-purple border border-purple-400'
                                    : 'bg-white/[0.05] text-slate-300 hover:bg-white/10 border border-white/10'
                            }`}
                        >
                            {chip.label}
                        </button>
                    ))}
                </div>
            </div>

            {/* 4. Lưới 6 Ô Linh Vật (Hiển Thị Quỹ Nhóm & Cược Cá Nhân) */}
            <div className="grid grid-cols-3 gap-2.5">
                {MASCOTS.map((m) => {
                    const roomPool = totalPerMascot[m.key] || 0;
                    const pendingBet = pendingBets[m.key] || 0;
                    const placedBet = myRoundBets[m.key] || 0;
                    const totalMyBetOnMascot = pendingBet + placedBet;

                    const isWinning = phase === 'SHOW_RESULT' && rolledKeys.includes(m.key);
                    const winCount = phase === 'SHOW_RESULT' ? rolledKeys.filter(k => k === m.key).length : 0;

                    return (
                        <div
                            key={m.key}
                            onClick={() => handleAddBet(m.key)}
                            className={`relative glass-card-interactive rounded-2xl p-3 flex flex-col items-center justify-center cursor-pointer transition-all duration-200 border-2 select-none active:scale-95 bg-gradient-to-b ${m.color} ${
                                totalMyBetOnMascot > 0 
                                    ? 'border-purple-400 shadow-glow-purple scale-[1.02]' 
                                    : 'border-white/10 hover:border-purple-500/40'
                            } ${isWinning ? 'ring-2 ring-emerald-400 shadow-glow-cyan animate-pulse' : ''} ${
                                isBetLocked ? 'opacity-80 pointer-events-none' : ''
                            }`}
                        >
                            {/* Win Badge if matching */}
                            {isWinning && (
                                <span className="absolute -top-2 right-2 px-1.5 py-0.2 rounded-full bg-emerald-500 text-slate-950 text-[9px] font-black font-orbitron shadow-md">
                                    x{winCount}
                                </span>
                            )}

                            {/* Mascot Icon */}
                            <span className="text-3xl filter drop-shadow-md my-0.5">
                                {m.icon}
                            </span>
                            
                            {/* Mascot Name */}
                            <span className="text-xs font-bold text-slate-100">
                                {m.name}
                            </span>

                            {/* Quỹ cược phòng của linh vật này */}
                            <div className="mt-1 flex items-center space-x-1 text-[10px] font-mono text-purple-300 bg-purple-950/60 px-1.5 py-0.2 rounded-md border border-purple-500/30">
                                <Coins className="w-2.5 h-2.5 text-amber-400" />
                                <span>{roomPool.toLocaleString('vi-VN')}</span>
                            </div>

                            {/* Cược cá nhân */}
                            {totalMyBetOnMascot > 0 && (
                                <div className="mt-1 flex items-center space-x-1 px-1.5 py-0.2 rounded-full bg-emerald-950/80 border border-emerald-400 text-emerald-300 text-[9px] font-mono font-bold">
                                    <span>{totalMyBetOnMascot.toLocaleString('vi-VN')}</span>
                                    {pendingBet > 0 && (
                                        <span 
                                            onClick={(e) => handleClearMascot(e, m.key)}
                                            title="Xóa cược tạm ô này"
                                            className="text-rose-400 hover:text-rose-200 ml-0.5 cursor-pointer"
                                        >
                                            ✕
                                        </span>
                                    )}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>

            {/* 5. Tổng Kết & Nút Xóa */}
            <div className="glass-panel rounded-2xl p-3 border border-white/10 flex items-center justify-between text-xs">
                <div className="flex flex-col space-y-0.5">
                    {totalMyRoundAmount > 0 && (
                        <span className="text-slate-400 text-[11px]">
                            Đã cược: <strong className="text-emerald-400 font-mono">{totalMyRoundAmount.toLocaleString('vi-VN')} Xu</strong>
                        </span>
                    )}
                    <div className="flex items-center space-x-2">
                        <span className="text-slate-400">Cược chờ gửi:</span>
                        <span className="font-mono font-bold text-sm text-amber-300">
                            {totalPendingAmount.toLocaleString('vi-VN')} Xu
                        </span>
                    </div>
                </div>

                {totalPendingAmount > 0 && (
                    <button
                        onClick={handleClearAll}
                        disabled={isBetLocked}
                        className="text-[11px] text-rose-400 hover:text-rose-300 font-medium"
                    >
                        Xóa cược chờ
                    </button>
                )}
            </div>

            {/* Error Message */}
            {errorMsg && (
                <div className="flex items-center p-2.5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-xs">
                    <AlertCircle className="w-4 h-4 text-rose-400 mr-2 flex-shrink-0" />
                    <span>{errorMsg}</span>
                </div>
            )}

            {/* 6. Nút Vào Cược Bầu Cua */}
            <button
                onClick={handlePlaceBet}
                disabled={isBetLocked || isSubmitting || totalPendingAmount < 1000 || userCredits < totalPendingAmount}
                className="w-full py-3.5 rounded-2xl font-orbitron font-extrabold text-sm uppercase tracking-wider transition-all duration-200 shadow-xl flex items-center justify-center space-x-2 neon-btn-purple shadow-glow-purple active:scale-98 disabled:opacity-50 disabled:pointer-events-none"
            >
                {isBetLocked ? (
                    <>
                        <Lock className="w-4 h-4" />
                        <span>ĐÃ KHÓA CƯỢC ({phase === 'ROLLING' ? 'ĐANG LẮC' : 'CHỜ PHIÊN MỚI'})</span>
                    </>
                ) : (
                    <>
                        <Sparkles className="w-4 h-4 text-amber-300" />
                        <span>
                            {totalPendingAmount > 0 
                                ? `VÀO CƯỢC (${totalPendingAmount.toLocaleString('vi-VN')} XU)`
                                : 'CHỌN LINH VẬT ĐỂ CƯỢC'}
                        </span>
                    </>
                )}
            </button>

            {/* 7. Khung Live Chat Bầu Cua */}
            <div className="pt-1">
                <LiveRoomChat 
                    messages={chatMessages} 
                    onSendMessage={handleSendChat} 
                    currentPsid={currentPsid}
                    quickMessages={[
                        '🍐 Bắt Bầu đi!',
                        '🦀 Theo Cua!',
                        '🦐 Tôm về bờ!',
                        '🐟 Cá nhảy cầu',
                        '🦌 Tất tay Nai!'
                    ]}
                />
            </div>
        </div>
    );
}
