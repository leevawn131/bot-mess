import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useGame } from '../../context/GameContext';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../api/client';
import Dice from './Dice';
import LiveRoomChat from './LiveRoomChat';
import { 
    Coins, 
    Sparkles, 
    Flame, 
    AlertCircle, 
    TrendingUp,
    Users,
    Clock,
    Lock,
    Zap,
    Shield
} from 'lucide-react';

export default function TaiXiuMultiplayer() {
    const { profile, updateBalance } = useGame();
    const { gameToken } = useAuth();

    // State phòng chơi nhận qua SSE
    const [sessionID, setSessionID] = useState('000000');
    const [phase, setPhase] = useState('WAITING_BETS'); // 'WAITING_BETS' | 'ROLLING' | 'SHOW_RESULT'
    const [timeLeft, setTimeLeft] = useState(45);
    const [totalTai, setTotalTai] = useState(0);
    const [totalXiu, setTotalXiu] = useState(0);
    const [roomBets, setRoomBets] = useState([]);
    const [dice, setDice] = useState([1, 2, 3]);
    const [total, setTotal] = useState(6);
    const [resultType, setResultType] = useState('xiu');
    const [isBao, setIsBao] = useState(false);
    const [lastOutcome, setLastOutcome] = useState(null);
    const [history, setHistory] = useState([]);
    const [chatMessages, setChatMessages] = useState([]);

    // State cược của người dùng hiện tại
    const [choice, setChoice] = useState('tai'); // 'tai' | 'xiu'
    const [betAmount, setBetAmount] = useState(10000);
    const [myRoundBet, setMyRoundBet] = useState(null); // { choice, amount }
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [errorMsg, setErrorMsg] = useState(null);
    const [showChat, setShowChat] = useState(true);

    const userCredits = profile?.credits ?? 0;
    const currentPsid = profile?.psid;
    const currentPsidRef = useRef(currentPsid);

    useEffect(() => {
        currentPsidRef.current = currentPsid;
    }, [currentPsid]);

    // Tính tỷ lệ phần trăm cược giữa Tài và Xỉu
    const totalPool = totalTai + totalXiu;
    const taiPercent = totalPool > 0 ? Math.round((totalTai / totalPool) * 100) : 50;
    const xiuPercent = 100 - taiPercent;

    // Đếm số người cược từng cửa
    const taiBettorsCount = roomBets.filter(b => b.choice === 'tai').length;
    const xiuBettorsCount = roomBets.filter(b => b.choice === 'xiu').length;

    // Thiết lập kết nối Server-Sent Events (SSE)
    useEffect(() => {
        const token = gameToken || localStorage.getItem('darkwin_game_session_token');
        if (!token) return;

        const sseUrl = `/api/game/taixiu/stream?token=${encodeURIComponent(token)}`;
        const eventSource = new EventSource(sseUrl);

        eventSource.addEventListener('init_room', (e) => {
            try {
                const data = JSON.parse(e.data);
                setSessionID(data.sessionID);
                setPhase(data.phase);
                setTimeLeft(data.timeLeft);
                setTotalTai(data.totalTai || 0);
                setTotalXiu(data.totalXiu || 0);
                setRoomBets(data.bets || []);
                setDice(data.dice || [1, 2, 3]);
                setTotal(data.total || 6);
                setResultType(data.result || 'xiu');
                if (data.lastResult) setLastOutcome(data.lastResult);
                if (Array.isArray(data.history)) setHistory(data.history);
                if (Array.isArray(data.chatBuffer)) setChatMessages(data.chatBuffer);
            } catch (err) {
                console.error('[SSE Init Error]:', err);
            }
        });

        eventSource.addEventListener('tick', (e) => {
            try {
                const data = JSON.parse(e.data);
                setTimeLeft(data.timeLeft);
                setPhase(data.phase);
                if (data.sessionID) setSessionID(data.sessionID);
                if (data.totalTai !== undefined) setTotalTai(data.totalTai);
                if (data.totalXiu !== undefined) setTotalXiu(data.totalXiu);
            } catch (_) {}
        });

        eventSource.addEventListener('new_bet', (e) => {
            try {
                const data = JSON.parse(e.data);
                setTotalTai(data.totalTai);
                setTotalXiu(data.totalXiu);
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
            } catch (_) {}
        });

        eventSource.addEventListener('round_result', (e) => {
            try {
                const data = JSON.parse(e.data);
                setPhase('SHOW_RESULT');
                setDice(data.dice);
                setTotal(data.total);
                setResultType(data.result);
                setIsBao(Boolean(data.isBao));
                setLastOutcome(data);

                // Cập nhật soi cầu
                setHistory(prev => [
                    ...prev.slice(-19),
                    {
                        sessionID: data.sessionID,
                        result: data.result,
                        total: data.total,
                        dice1: data.dice[0],
                        dice2: data.dice[1],
                        dice3: data.dice[2]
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
                console.error('[SSE Result Error]:', err);
            }
        });

        eventSource.addEventListener('new_round', (e) => {
            try {
                const data = JSON.parse(e.data);
                setPhase('WAITING_BETS');
                setTimeLeft(data.timeLeft || 45);
                setSessionID(data.sessionID);
                setTotalTai(0);
                setTotalXiu(0);
                setRoomBets([]);
                setMyRoundBet(null);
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

    // Các mức chip nhanh
    const CHIP_PRESETS = [
        { label: '+1K', value: 1000 },
        { label: '+5K', value: 5000 },
        { label: '+20K', value: 20000 },
        { label: '+100K', value: 100000 },
        { label: '50%', type: 'half' },
        { label: 'ALL IN', type: 'all' }
    ];

    const handleAddChip = (chip) => {
        if (phase !== 'WAITING_BETS' || timeLeft <= 2) return;
        if (chip.type === 'all') {
            setBetAmount(Math.max(1000, userCredits));
        } else if (chip.type === 'half') {
            setBetAmount(Math.max(1000, Math.floor(userCredits / 2)));
        } else {
            setBetAmount(prev => Math.min(userCredits, prev + chip.value));
        }
        setErrorMsg(null);
    };

    const handleClearBet = () => {
        if (phase !== 'WAITING_BETS' || timeLeft <= 2) return;
        setBetAmount(1000);
        setErrorMsg(null);
    };

    // Đặt cược vào phòng
    const handlePlaceBet = async () => {
        if (isSubmitting) return;
        if (phase !== 'WAITING_BETS') {
            setErrorMsg('Phiên cược đã khóa! Vui lòng chờ phiên tiếp theo.');
            return;
        }
        if (timeLeft <= 2) {
            setErrorMsg('Đã hết thời gian cược! Đang chuẩn bị lắc đĩa.');
            return;
        }
        if (betAmount < 1000) {
            setErrorMsg('Số tiền cược tối thiểu là 1,000 xu!');
            return;
        }
        if (betAmount > userCredits) {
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
            const res = await api.betTaiXiu(choice, betAmount, token);
            if (res.success) {
                setMyRoundBet(prev => ({
                    choice,
                    amount: (prev?.amount || 0) + betAmount
                }));
                updateBalance(res.newBalance);
            } else {
                throw new Error(res.message || 'Lỗi đặt cược!');
            }
        } catch (err) {
            setErrorMsg(err.message || 'Không thể đặt cược vào phòng!');
        } finally {
            setIsSubmitting(false);
        }
    };

    // Gửi tin nhắn chat
    const handleSendChat = async (message) => {
        const token = gameToken || localStorage.getItem('darkwin_game_session_token');
        if (!token) return;
        await api.sendChatMessage(message, token);
    };

    const isBetLocked = phase !== 'WAITING_BETS' || timeLeft <= 2;

    return (
        <div className="flex flex-col space-y-3 pb-24 animate-in fade-in duration-300">

            {/* 1. Thanh Soi Cầu & Thông Tin Phiên */}
            <div className="glass-panel rounded-2xl p-2.5 border border-white/10 flex items-center justify-between">
                <div className="flex items-center space-x-2 overflow-hidden flex-1 mr-2">
                    <span className="text-[10px] font-orbitron font-bold text-cyan-400 bg-cyan-950/60 px-2 py-0.5 rounded-full border border-cyan-500/30 flex-shrink-0">
                        #{sessionID}
                    </span>
                    
                    <div className="flex items-center space-x-1.5 overflow-x-auto py-0.5 scrollbar-none">
                        {history.map((item, idx) => {
                            const isTai = item.result === 'tai';
                            const isB = item.result === 'bao';
                            return (
                                <div
                                    key={idx}
                                    title={`Phiên #${item.sessionID || idx}: ${item.result?.toUpperCase()} (${item.total}đ)`}
                                    className={`w-5 h-5 rounded-full flex items-center justify-center font-bold text-[9px] font-orbitron flex-shrink-0 shadow-sm ${
                                        isB 
                                            ? 'bg-purple-600 text-white shadow-glow-purple' 
                                            : isTai 
                                                ? 'bg-rose-600 text-white shadow-glow-rose' 
                                                : 'bg-cyan-600 text-white shadow-glow-cyan'
                                    }`}
                                >
                                    {isB ? 'B' : isTai ? 'T' : 'X'}
                                </div>
                            );
                        })}
                    </div>
                </div>

                <div className="flex items-center space-x-1 text-[11px] font-mono font-bold text-slate-300 flex-shrink-0">
                    <Users className="w-3.5 h-3.5 text-purple-400" />
                    <span>{roomBets.length}</span>
                </div>
            </div>

            {/* 2. Đĩa Xúc Xắc Trung Tâm & Đồng Hồ Đếm Ngược Đồng Bộ */}
            <div className="relative glass-panel rounded-3xl p-4 border border-white/10 shadow-2xl flex flex-col items-center justify-center overflow-hidden">
                <div className="absolute -top-10 -right-10 w-40 h-40 bg-purple-500/15 rounded-full blur-3xl pointer-events-none" />
                <div className="absolute -bottom-10 -left-10 w-40 h-40 bg-cyan-500/15 rounded-full blur-3xl pointer-events-none" />

                {/* Cyber Bowl & Plate */}
                <div className={`relative w-48 h-48 rounded-full bg-gradient-to-b from-[#141b2f] to-[#0a0f1d] border-4 flex flex-col items-center justify-center shadow-[inset_0_4px_20px_rgba(0,0,0,0.8),0_10px_30px_rgba(0,0,0,0.5)] transition-all ${
                    phase === 'ROLLING'
                        ? 'border-purple-500 shadow-glow-purple animate-shake scale-105'
                        : isBetLocked 
                            ? 'border-rose-500/80 shadow-glow-rose'
                            : 'border-slate-700/80'
                }`}>
                    {/* Pha 1: Đếm ngược cược (WAITING_BETS) */}
                    {phase === 'WAITING_BETS' && (
                        <div className="flex flex-col items-center justify-center space-y-1">
                            {/* Đồng hồ số đếm ngược khổng lồ */}
                            <div className="relative flex items-center justify-center">
                                <div className={`text-4xl font-orbitron font-extrabold tracking-wider ${
                                    timeLeft <= 5 
                                        ? 'text-rose-500 animate-ping' 
                                        : timeLeft <= 15 
                                            ? 'text-amber-400' 
                                            : 'text-cyan-300'
                                }`}>
                                    {timeLeft}
                                </div>
                            </div>
                            <span className={`text-[10px] font-mono uppercase tracking-wider font-bold ${
                                timeLeft <= 5 ? 'text-rose-400' : 'text-slate-400'
                            }`}>
                                {timeLeft <= 5 ? 'KHÓA CƯỢC' : 'ĐANG NHẬN CƯỢC'}
                            </span>
                        </div>
                    )}

                    {/* Pha 2: Lắc đĩa (ROLLING) */}
                    {phase === 'ROLLING' && (
                        <div className="flex flex-col items-center justify-center space-y-2">
                            <div className="w-12 h-12 rounded-full bg-purple-500/20 border border-purple-400 flex items-center justify-center animate-spin">
                                <Flame className="w-6 h-6 text-purple-300" />
                            </div>
                            <span className="text-xs font-orbitron font-bold text-purple-300 animate-pulse">
                                ĐANG LẮC BÁT...
                            </span>
                        </div>
                    )}

                    {/* Pha 3: Mở bát kết quả (SHOW_RESULT) */}
                    {phase === 'SHOW_RESULT' && (
                        <div className="flex flex-col items-center justify-center space-y-2 animate-in zoom-in-95 duration-200">
                            <div className="flex items-center space-x-1.5">
                                <Dice value={dice[0]} size="sm" />
                                <Dice value={dice[1]} size="sm" />
                                <Dice value={dice[2]} size="sm" />
                            </div>
                            <div className={`px-3 py-1 rounded-full font-orbitron font-extrabold text-xs shadow-md ${
                                isBao
                                    ? 'bg-purple-600/40 border border-purple-500 text-purple-300 shadow-glow-purple'
                                    : resultType === 'tai'
                                        ? 'bg-rose-600/40 border border-rose-500 text-rose-300 shadow-glow-rose'
                                        : 'bg-cyan-600/40 border border-cyan-500 text-cyan-300 shadow-glow-cyan'
                            }`}>
                                {isBao ? `BÃO (${dice[0]}-${dice[1]}-${dice[2]})` : `${total} - ${resultType.toUpperCase()}`}
                            </div>
                        </div>
                    )}
                </div>

                {/* Tỷ lệ cược % giữa 2 cửa */}
                <div className="w-full mt-3 px-2">
                    <div className="flex items-center justify-between text-[11px] font-mono font-bold mb-1">
                        <span className="text-cyan-400">XỈU {xiuPercent}%</span>
                        <span className="text-rose-400">TÀI {taiPercent}%</span>
                    </div>
                    <div className="w-full h-2 bg-slate-900 rounded-full overflow-hidden flex border border-white/10">
                        <div 
                            className="h-full bg-cyan-500 transition-all duration-300" 
                            style={{ width: `${xiuPercent}%` }} 
                        />
                        <div 
                            className="h-full bg-rose-500 transition-all duration-300" 
                            style={{ width: `${taiPercent}%` }} 
                        />
                    </div>
                </div>

                {/* Banner kết quả của ván vừa rồi */}
                {lastOutcome && phase === 'SHOW_RESULT' && (
                    <div className={`mt-3 w-full p-2.5 rounded-xl text-center text-xs font-semibold animate-in zoom-in-95 duration-200 ${
                        lastOutcome.isBao 
                            ? 'bg-purple-950/80 border border-purple-500/50 text-purple-300 shadow-glow-purple'
                            : myRoundBet?.choice === lastOutcome.result
                                ? 'bg-emerald-950/80 border border-emerald-500/50 text-emerald-300 shadow-glow-cyan'
                                : 'bg-rose-950/80 border border-rose-500/50 text-rose-300'
                    }`}>
                        {lastOutcome.message}
                    </div>
                )}
            </div>

            {/* 3. Hai Cửa Cược Live (TÀI vs XỈU) */}
            <div className="grid grid-cols-2 gap-3">
                {/* Cửa XỈU (3 - 10) */}
                <div
                    onClick={() => !isBetLocked && setChoice('xiu')}
                    className={`relative glass-card-interactive rounded-2xl p-3.5 flex flex-col items-center justify-center cursor-pointer transition-all duration-200 border-2 select-none active:scale-95 ${
                        choice === 'xiu'
                            ? 'bg-gradient-to-b from-cyan-950/70 to-[#0b1b2b] border-cyan-400 shadow-glow-cyan scale-[1.02]'
                            : 'border-white/10 hover:border-cyan-500/40 opacity-80'
                    } ${isBetLocked ? 'opacity-60 pointer-events-none' : ''}`}
                >
                    <div className="text-[10px] font-mono uppercase text-cyan-400 tracking-wider font-semibold">
                        TỔNG 3 - 10
                    </div>
                    <div className="text-2xl font-orbitron font-extrabold text-cyan-300 my-0.5 tracking-tight">
                        XỈU
                    </div>
                    
                    {/* Tổng tiền cược cửa Xỉu */}
                    <div className="flex items-center space-x-1 font-mono text-xs font-bold text-cyan-300 bg-cyan-950/60 px-2 py-0.5 rounded-full border border-cyan-500/30 mt-1">
                        <Coins className="w-3 h-3 text-cyan-400" />
                        <span>{totalXiu.toLocaleString('vi-VN')} Xu</span>
                    </div>
                    <span className="text-[9px] text-slate-400 font-mono mt-0.5">
                        {xiuBettorsCount} người cược
                    </span>

                    {myRoundBet?.choice === 'xiu' && (
                        <div className="mt-1 px-1.5 py-0.2 rounded bg-cyan-500/20 text-cyan-300 text-[9px] font-bold border border-cyan-500/40">
                            Đã cược: {myRoundBet.amount.toLocaleString('vi-VN')}
                        </div>
                    )}
                </div>

                {/* Cửa TÀI (11 - 18) */}
                <div
                    onClick={() => !isBetLocked && setChoice('tai')}
                    className={`relative glass-card-interactive rounded-2xl p-3.5 flex flex-col items-center justify-center cursor-pointer transition-all duration-200 border-2 select-none active:scale-95 ${
                        choice === 'tai'
                            ? 'bg-gradient-to-b from-rose-950/70 to-[#2b0b14] border-rose-500 shadow-glow-rose scale-[1.02]'
                            : 'border-white/10 hover:border-rose-500/40 opacity-80'
                    } ${isBetLocked ? 'opacity-60 pointer-events-none' : ''}`}
                >
                    <div className="text-[10px] font-mono uppercase text-rose-400 tracking-wider font-semibold">
                        TỔNG 11 - 18
                    </div>
                    <div className="text-2xl font-orbitron font-extrabold text-rose-300 my-0.5 tracking-tight">
                        TÀI
                    </div>
                    
                    {/* Tổng tiền cược cửa Tài */}
                    <div className="flex items-center space-x-1 font-mono text-xs font-bold text-rose-300 bg-rose-950/60 px-2 py-0.5 rounded-full border border-rose-500/30 mt-1">
                        <Coins className="w-3 h-3 text-rose-400" />
                        <span>{totalTai.toLocaleString('vi-VN')} Xu</span>
                    </div>
                    <span className="text-[9px] text-slate-400 font-mono mt-0.5">
                        {taiBettorsCount} người cược
                    </span>

                    {myRoundBet?.choice === 'tai' && (
                        <div className="mt-1 px-1.5 py-0.2 rounded bg-rose-500/20 text-rose-300 text-[9px] font-bold border border-rose-500/40">
                            Đã cược: {myRoundBet.amount.toLocaleString('vi-VN')}
                        </div>
                    )}
                </div>
            </div>

            {/* 4. Thanh Chọn Tiền Cược Nhanh */}
            <div className="glass-panel rounded-2xl p-2.5 border border-white/10 space-y-2">
                <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-400">Tiền cược:</span>
                    <div className="flex items-center space-x-1 font-mono font-bold text-amber-300">
                        <Coins className="w-3.5 h-3.5 text-amber-400" />
                        <span className="text-sm">{betAmount.toLocaleString('vi-VN')}</span>
                        <span className="text-[10px] text-amber-400/80">XU</span>
                    </div>
                </div>

                <div className="grid grid-cols-6 gap-1.5">
                    {CHIP_PRESETS.map((chip, idx) => (
                        <button
                            key={idx}
                            onClick={() => handleAddChip(chip)}
                            disabled={isBetLocked}
                            className="py-1.5 px-1 rounded-xl bg-white/[0.05] border border-white/10 hover:border-cyan-400/50 hover:bg-cyan-500/10 text-[10px] font-mono font-bold text-slate-200 active:scale-95 transition-all disabled:opacity-50"
                        >
                            {chip.label}
                        </button>
                    ))}
                </div>

                <div className="flex justify-end">
                    <button
                        onClick={handleClearBet}
                        disabled={isBetLocked}
                        className="text-[10px] text-slate-400 hover:text-rose-400 transition-colors"
                    >
                        Xóa cược về 1,000 xu
                    </button>
                </div>
            </div>

            {/* Error Message */}
            {errorMsg && (
                <div className="flex items-center p-2.5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-xs">
                    <AlertCircle className="w-4 h-4 text-rose-400 mr-2 flex-shrink-0" />
                    <span>{errorMsg}</span>
                </div>
            )}

            {/* 5. Nút Đặt Cược Lớn */}
            <button
                onClick={handlePlaceBet}
                disabled={isBetLocked || isSubmitting || userCredits < betAmount}
                className={`w-full py-3.5 rounded-2xl font-orbitron font-extrabold text-sm uppercase tracking-wider transition-all duration-200 shadow-xl flex items-center justify-center space-x-2 active:scale-98 ${
                    choice === 'tai'
                        ? 'neon-btn-rose shadow-glow-rose'
                        : 'neon-btn-cyan shadow-glow-cyan'
                } disabled:opacity-50 disabled:pointer-events-none`}
            >
                {isBetLocked ? (
                    <>
                        <Lock className="w-4 h-4" />
                        <span>ĐÃ KHÓA CƯỢC ({phase === 'ROLLING' ? 'ĐANG LẮC' : 'CHỜ PHIÊN MỚI'})</span>
                    </>
                ) : (
                    <>
                        <Flame className="w-4 h-4" />
                        <span>VÀO CƯỢC {choice.toUpperCase()} ({betAmount.toLocaleString('vi-VN')} XU)</span>
                    </>
                )}
            </button>

            {/* 6. Live Chat Phòng Nhóm */}
            <div className="pt-1">
                <LiveRoomChat 
                    messages={chatMessages} 
                    onSendMessage={handleSendChat} 
                    currentPsid={currentPsid} 
                />
            </div>
        </div>
    );
}
