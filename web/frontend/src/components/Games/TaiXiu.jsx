import React, { useState, useEffect } from 'react';
import { useGame } from '../../context/GameContext';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../api/client';
import Dice from './Dice';
import { 
    Coins, 
    Sparkles, 
    Flame, 
    AlertCircle, 
    RotateCcw, 
    TrendingUp,
    Volume2,
    VolumeX,
    CheckCircle2
} from 'lucide-react';

export default function TaiXiu() {
    const { profile, updateBalance } = useGame();
    const { gameToken } = useAuth();

    // State cược
    const [choice, setChoice] = useState('tai'); // 'tai' | 'xiu'
    const [betAmount, setBetAmount] = useState(10000);
    const [isRolling, setIsRolling] = useState(false);
    
    // State kết quả
    const [dice, setDice] = useState([2, 4, 5]);
    const [total, setTotal] = useState(11);
    const [resultType, setResultType] = useState('tai'); // 'tai' | 'xiu' | 'bao'
    const [lastOutcome, setLastOutcome] = useState(null);
    const [history, setHistory] = useState([]);
    const [errorMsg, setErrorMsg] = useState(null);

    const userCredits = profile?.credits ?? 0;

    // Tải lịch sử soi cầu
    const loadHistory = async () => {
        const token = gameToken || localStorage.getItem('darkwin_game_session_token');
        if (!token) return;
        try {
            const res = await api.getTaiXiuHistory(token);
            if (res.success && Array.isArray(res.history)) {
                setHistory(res.history);
            }
        } catch (_) {}
    };

    useEffect(() => {
        loadHistory();
    }, [gameToken]);

    // Các mệnh giá chip nhanh
    const CHIP_PRESETS = [
        { label: '+1K', value: 1000 },
        { label: '+5K', value: 5000 },
        { label: '+20K', value: 20000 },
        { label: '+100K', value: 100000 },
        { label: '50%', type: 'half' },
        { label: 'ALL IN', type: 'all' }
    ];

    const handleAddChip = (chip) => {
        if (isRolling) return;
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
        if (isRolling) return;
        setBetAmount(1000);
        setErrorMsg(null);
    };

    // Thực hiện quay và gửi cược lên server
    const handleBet = async () => {
        if (isRolling) return;
        if (!choice) {
            setErrorMsg('Vui lòng chọn cửa TÀI hoặc XỈU!');
            return;
        }
        if (betAmount < 1000) {
            setErrorMsg('Số tiền cược tối thiểu là 1,000 xu!');
            return;
        }
        if (betAmount > userCredits) {
            setErrorMsg('Số dư của bạn không đủ để đặt cược!');
            return;
        }

        const token = gameToken || localStorage.getItem('darkwin_game_session_token');
        if (!token) {
            setErrorMsg('Mất phiên làm việc. Vui lòng đăng nhập lại!');
            return;
        }

        setIsRolling(true);
        setErrorMsg(null);
        setLastOutcome(null);

        // Hiệu ứng xúc xắc nhảy ngẫu nhiên trước khi server trả về
        const rollInterval = setInterval(() => {
            setDice([
                Math.floor(Math.random() * 6) + 1,
                Math.floor(Math.random() * 6) + 1,
                Math.floor(Math.random() * 6) + 1
            ]);
        }, 80);

        try {
            // Chờ tối thiểu 1.2s animation lắc đĩa
            const [res] = await Promise.all([
                api.betTaiXiu(choice, betAmount, token),
                new Promise(r => setTimeout(r, 1200))
            ]);

            clearInterval(rollInterval);

            if (res.success) {
                setDice(res.dice);
                setTotal(res.total);
                setResultType(res.result);
                setLastOutcome(res);
                updateBalance(res.new_balance);

                // Cập nhật soi cầu
                setHistory(prev => [
                    ...prev.slice(-19),
                    {
                        sessionID: res.session_id,
                        result: res.result,
                        total: res.total,
                        dice1: res.dice[0],
                        dice2: res.dice[1],
                        dice3: res.dice[2]
                    }
                ]);
            } else {
                throw new Error(res.message || 'Lỗi đặt cược!');
            }
        } catch (err) {
            clearInterval(rollInterval);
            setErrorMsg(err.message || 'Lỗi kết nối máy chủ cược!');
        } finally {
            setIsRolling(false);
        }
    };

    return (
        <div className="flex flex-col space-y-3 pb-24 animate-in fade-in duration-300">
            
            {/* 1. Bảng Soi Cầu Mini (History Ball Bar) */}
            <div className="glass-panel rounded-2xl p-2.5 border border-white/10">
                <div className="flex items-center justify-between text-[11px] font-semibold text-slate-400 mb-1.5 px-1">
                    <span className="flex items-center space-x-1">
                        <TrendingUp className="w-3.5 h-3.5 text-cyan-400" />
                        <span>SOI CẦU GẦN ĐÂY</span>
                    </span>
                    <span className="text-[10px] font-mono text-slate-400">
                        {history.length} phiên
                    </span>
                </div>

                <div className="flex items-center space-x-1.5 overflow-x-auto py-1 scrollbar-none">
                    {history.length === 0 ? (
                        <span className="text-[11px] text-slate-400 italic py-1 px-1">Chưa có dữ liệu phiên cược...</span>
                    ) : (
                        history.map((item, idx) => {
                            const isTai = item.result === 'tai';
                            const isBao = item.result === 'bao';
                            return (
                                <div
                                    key={idx}
                                    title={`Phiên #${item.sessionID || idx}: ${item.result?.toUpperCase()} (${item.total} điểm)`}
                                    className={`w-6 h-6 rounded-full flex items-center justify-center font-bold text-[10px] font-orbitron flex-shrink-0 shadow-sm transition-transform hover:scale-110 ${
                                        isBao 
                                            ? 'bg-gradient-to-br from-purple-500 to-indigo-600 text-white shadow-glow-purple ring-1 ring-purple-300' 
                                            : isTai 
                                                ? 'bg-gradient-to-br from-rose-500 to-red-600 text-white shadow-glow-rose' 
                                                : 'bg-gradient-to-br from-cyan-500 to-blue-600 text-white shadow-glow-cyan'
                                    }`}
                                >
                                    {isBao ? 'B' : isTai ? 'T' : 'X'}
                                </div>
                            );
                        })
                    )}
                </div>
            </div>

            {/* 2. Đĩa Xúc Xắc Bát Cyberpunk (Bowl & Plate Area) */}
            <div className="relative glass-panel rounded-3xl p-5 border border-white/10 shadow-2xl flex flex-col items-center justify-center overflow-hidden">
                {/* Background Accent Glow */}
                <div className="absolute -top-10 -right-10 w-40 h-40 bg-purple-500/15 rounded-full blur-3xl pointer-events-none" />
                <div className="absolute -bottom-10 -left-10 w-40 h-40 bg-cyan-500/15 rounded-full blur-3xl pointer-events-none" />

                {/* Cyber Plate Circle */}
                <div className={`relative w-56 h-56 rounded-full bg-gradient-to-b from-[#161f36] to-[#0d1424] border-4 border-slate-700/80 shadow-[inset_0_4px_20px_rgba(0,0,0,0.8),0_10px_30px_rgba(0,0,0,0.5)] flex items-center justify-center transition-all ${
                    isRolling ? 'animate-shake scale-105 border-cyan-400/80 shadow-glow-cyan' : ''
                }`}>
                    {/* Glowing Plate Inner Ring */}
                    <div className="absolute inset-3 rounded-full border border-dashed border-white/10 pointer-events-none" />

                    {/* 3 Dice Elements */}
                    <div className="flex items-center space-x-2 z-10">
                        <Dice value={dice[0]} isRolling={isRolling} size="md" />
                        <Dice value={dice[1]} isRolling={isRolling} size="md" />
                        <Dice value={dice[2]} isRolling={isRolling} size="md" />
                    </div>
                </div>

                {/* Kết quả Điểm Tổng & Nhãn */}
                <div className="mt-4 flex items-center space-x-2">
                    <div className={`px-4 py-1.5 rounded-full font-orbitron font-bold text-sm shadow-md transition-all flex items-center space-x-1.5 ${
                        resultType === 'bao'
                            ? 'bg-purple-600/30 border border-purple-500 text-purple-300 shadow-glow-purple'
                            : resultType === 'tai'
                                ? 'bg-rose-600/30 border border-rose-500 text-rose-300 shadow-glow-rose'
                                : 'bg-cyan-600/30 border border-cyan-500 text-cyan-300 shadow-glow-cyan'
                    }`}>
                        <Sparkles className="w-4 h-4" />
                        <span>
                            {resultType === 'bao' 
                                ? `BÃO (${dice[0]}-${dice[1]}-${dice[2]})` 
                                : `${total} - ${resultType === 'tai' ? 'TÀI' : 'XỈU'}`}
                        </span>
                    </div>
                </div>

                {/* Outcome Toast Notification */}
                {lastOutcome && (
                    <div className={`mt-3 w-full p-2.5 rounded-xl text-center text-xs font-semibold animate-in zoom-in-95 duration-200 ${
                        lastOutcome.is_win
                            ? 'bg-emerald-950/80 border border-emerald-500/50 text-emerald-300 shadow-glow-cyan'
                            : 'bg-rose-950/80 border border-rose-500/50 text-rose-300'
                    }`}>
                        {lastOutcome.message}
                    </div>
                )}
            </div>

            {/* 3. Hai Cửa Cược Lớn (TÀI / XỈU Doors) */}
            <div className="grid grid-cols-2 gap-3">
                {/* Cửa XỈU (3 - 10) */}
                <div
                    onClick={() => !isRolling && setChoice('xiu')}
                    className={`relative glass-card-interactive rounded-2xl p-4 flex flex-col items-center justify-center cursor-pointer transition-all duration-200 border-2 select-none active:scale-95 ${
                        choice === 'xiu'
                            ? 'bg-gradient-to-b from-cyan-950/60 to-[#0b1b2b] border-cyan-400 shadow-glow-cyan scale-[1.02]'
                            : 'border-white/10 hover:border-cyan-500/40 opacity-80'
                    }`}
                >
                    <div className="text-[11px] font-mono uppercase text-cyan-400 tracking-wider font-semibold">
                        TỔNG 3 - 10
                    </div>
                    <div className="text-2xl font-orbitron font-extrabold text-cyan-300 my-0.5 tracking-tight">
                        XỈU
                    </div>
                    <div className="text-[10px] text-slate-400 font-medium">
                        Tỷ lệ 1 : 1
                    </div>

                    {choice === 'xiu' && (
                        <div className="absolute top-2 right-2 w-2 h-2 rounded-full bg-cyan-400 shadow-glow-cyan animate-ping" />
                    )}
                </div>

                {/* Cửa TÀI (11 - 18) */}
                <div
                    onClick={() => !isRolling && setChoice('tai')}
                    className={`relative glass-card-interactive rounded-2xl p-4 flex flex-col items-center justify-center cursor-pointer transition-all duration-200 border-2 select-none active:scale-95 ${
                        choice === 'tai'
                            ? 'bg-gradient-to-b from-rose-950/60 to-[#2b0b14] border-rose-500 shadow-glow-rose scale-[1.02]'
                            : 'border-white/10 hover:border-rose-500/40 opacity-80'
                    }`}
                >
                    <div className="text-[11px] font-mono uppercase text-rose-400 tracking-wider font-semibold">
                        TỔNG 11 - 18
                    </div>
                    <div className="text-2xl font-orbitron font-extrabold text-rose-300 my-0.5 tracking-tight">
                        TÀI
                    </div>
                    <div className="text-[10px] text-slate-400 font-medium">
                        Tỷ lệ 1 : 1
                    </div>

                    {choice === 'tai' && (
                        <div className="absolute top-2 right-2 w-2 h-2 rounded-full bg-rose-500 shadow-glow-rose animate-ping" />
                    )}
                </div>
            </div>

            {/* Cảnh báo Bão */}
            <p className="text-[10px] text-center text-slate-400 italic">
                ⚠️ Cảnh báo: 3 mặt xúc xắc giống nhau = BÃO (Tất cả các cửa Tài & Xỉu đều thua).
            </p>

            {/* 4. Thanh Chọn Tiền Nhanh (Chips Bar & Amount Input) */}
            <div className="glass-panel rounded-2xl p-3 border border-white/10 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-400 font-medium">Tiền cược:</span>
                    <div className="flex items-center space-x-1.5 font-mono font-bold text-amber-300">
                        <Coins className="w-3.5 h-3.5 text-amber-400" />
                        <span className="text-sm">{betAmount.toLocaleString('vi-VN')}</span>
                        <span className="text-[10px] text-amber-400/80">XU</span>
                    </div>
                </div>

                {/* Nút Chip Nhanh */}
                <div className="grid grid-cols-6 gap-1.5">
                    {CHIP_PRESETS.map((chip, idx) => (
                        <button
                            key={idx}
                            onClick={() => handleAddChip(chip)}
                            disabled={isRolling}
                            className="py-1.5 px-1 rounded-xl bg-white/[0.05] border border-white/10 hover:border-cyan-400/50 hover:bg-cyan-500/10 text-[10px] font-mono font-bold text-slate-200 active:scale-95 transition-all disabled:opacity-50"
                        >
                            {chip.label}
                        </button>
                    ))}
                </div>

                {/* Quick Clear Button */}
                <div className="flex justify-end pt-1">
                    <button
                        onClick={handleClearBet}
                        disabled={isRolling}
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

            {/* 5. Nút Đặt Cược Lớn (Big Action Button) */}
            <button
                onClick={handleBet}
                disabled={isRolling || userCredits < betAmount}
                className={`w-full py-3.5 rounded-2xl font-orbitron font-extrabold text-sm uppercase tracking-wider transition-all duration-200 shadow-xl flex items-center justify-center space-x-2 active:scale-98 ${
                    choice === 'tai'
                        ? 'neon-btn-rose shadow-glow-rose'
                        : 'neon-btn-cyan shadow-glow-cyan'
                } disabled:opacity-50 disabled:pointer-events-none`}
            >
                <Flame className="w-4 h-4" />
                <span>
                    {isRolling 
                        ? 'ĐANG LẮC XÚC XẮC...' 
                        : `ĐẶT CƯỢC ${choice.toUpperCase()} (${betAmount.toLocaleString('vi-VN')} XU)`}
                </span>
            </button>
        </div>
    );
}
