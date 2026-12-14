import React, { useState, useEffect, useRef } from 'react';
import { useGame } from '../../context/GameContext';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../api/client';
import WorkVisualScene from './WorkVisualScene';
import { 
    Zap, 
    Briefcase, 
    Clock, 
    Crown, 
    AlertCircle, 
    Sparkles, 
    RotateCcw 
} from 'lucide-react';

export default function WorkShift() {
    const { profile, updateBalance, updateEnergy } = useGame();
    const { gameToken } = useAuth();

    // Trạng thái ca làm
    const [isWorking, setIsWorking] = useState(false);
    const [cooldownTimeLeft, setCooldownTimeLeft] = useState(0);
    const [lastResult, setLastResult] = useState(null);
    const [errorMsg, setErrorMsg] = useState(null);
    const [workGloveInfo, setWorkGloveInfo] = useState(null); // { bonusPercent, usesLeft }

    const currentEnergy = profile?.energy ?? 100;
    const maxEnergy = profile?.max_energy ?? 100;
    const hasVIP = Boolean(profile?.has_vip);

    // Đồng hồ đếm ngược Cooldown
    useEffect(() => {
        if (cooldownTimeLeft <= 0) return;

        const interval = setInterval(() => {
            setCooldownTimeLeft(prev => {
                if (prev <= 1) {
                    clearInterval(interval);
                    return 0;
                }
                return prev - 1;
            });
        }, 1000);

        return () => clearInterval(interval);
    }, [cooldownTimeLeft]);

    // Tải trạng thái làm việc khi mount
    useEffect(() => {
        const token = gameToken || localStorage.getItem('darkwin_game_session_token');
        if (!token) return;

        api.getWorkStatus(token).then(res => {
            if (res.success) {
                if (res.inCooldown && res.timeLeft > 0) {
                    setCooldownTimeLeft(res.timeLeft);
                }
                if (res.hasWorkGlove) {
                    setWorkGloveInfo({
                        bonusPercent: res.gloveBonusPercent,
                        usesLeft: res.gloveUsesLeft
                    });
                }
            }
        }).catch(() => {});
    }, [gameToken]);

    // Tính toán Visual State hiện tại
    let currentVisualState = 'IDLE';
    if (isWorking) {
        currentVisualState = 'WORKING';
    } else if (lastResult?.status === 'fail') {
        currentVisualState = 'FAIL';
    } else if (lastResult?.status === 'success') {
        currentVisualState = 'SUCCESS';
    } else if (cooldownTimeLeft > 0) {
        currentVisualState = 'COOLDOWN';
    } else if (currentEnergy < 15) {
        currentVisualState = 'OUT_OF_ENERGY';
    }

    // Thực hiện ca làm việc
    const handleStartWork = async () => {
        if (isWorking || cooldownTimeLeft > 0 || currentEnergy < 15) return;

        const token = gameToken || localStorage.getItem('darkwin_game_session_token');
        if (!token) {
            setErrorMsg('Mất phiên làm việc. Vui lòng đăng nhập lại!');
            return;
        }

        setIsWorking(true);
        setErrorMsg(null);
        setLastResult(null);

        try {
            // Chạy tối thiểu 1.4s animation hoạt họa
            const [res] = await Promise.all([
                api.doWork(token),
                new Promise(resolve => setTimeout(resolve, 1400))
            ]);

            if (res.status === 'success') {
                setLastResult(res);
                setCooldownTimeLeft(60);
                if (res.newBalance !== undefined) {
                    updateBalance(res.newBalance);
                }
                if (res.currentEnergy !== undefined) {
                    updateEnergy(res.currentEnergy, res.maxEnergy);
                }
                // Giảm lượt găng tay nếu có
                if (workGloveInfo && workGloveInfo.usesLeft > 0) {
                    setWorkGloveInfo(prev => ({
                        ...prev,
                        usesLeft: prev.usesLeft - 1
                    }));
                }
            } else if (res.status === 'fail') {
                setLastResult(res);
                setCooldownTimeLeft(60);
                if (res.newBalance !== undefined) {
                    updateBalance(res.newBalance);
                }
                if (res.currentEnergy !== undefined) {
                    updateEnergy(res.currentEnergy, res.maxEnergy);
                }
            } else if (res.status === 'cooldown') {
                setCooldownTimeLeft(res.timeLeft || 60);
            } else if (res.status === 'out_of_energy') {
                setErrorMsg(res.message || 'Không đủ 15 thể lực để làm việc!');
            } else {
                setErrorMsg(res.message || 'Không thể hoàn thành ca làm!');
            }

        } catch (err) {
            setErrorMsg(err.message || 'Lỗi máy chủ khi làm việc!');
        } finally {
            setIsWorking(false);
        }
    };

    return (
        <div className="space-y-3">
            {/* Header Khu Lao Động */}
            <div className="flex items-center justify-between px-1">
                <div className="flex items-center space-x-1.5">
                    <Briefcase className="w-4 h-4 text-cyan-400" />
                    <h3 className="font-orbitron text-xs font-bold text-slate-200 uppercase tracking-wider">
                        KHU LAO ĐỘNG CYBER
                    </h3>
                </div>

                {/* Các Buffs Đang Kích Hoạt */}
                <div className="flex items-center space-x-1.5 text-[10px] font-mono">
                    {hasVIP && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 flex items-center font-bold">
                            <Crown className="w-2.5 h-2.5 mr-0.5" /> VIP
                        </span>
                    )}
                    {workGloveInfo && workGloveInfo.usesLeft > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-400/30 flex items-center font-bold">
                            🧤 +{workGloveInfo.bonusPercent}% ({workGloveInfo.usesLeft})
                        </span>
                    )}
                </div>
            </div>

            {/* Màn Hình Visual Hoạt Họa 6 Trạng Thái */}
            <WorkVisualScene 
                visualState={currentVisualState}
                cooldownTimeLeft={cooldownTimeLeft}
                resultData={lastResult}
                currentEnergy={currentEnergy}
                maxEnergy={maxEnergy}
            />

            {/* Thông báo lỗi nếu có */}
            {errorMsg && (
                <div className="flex items-center p-2.5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-xs animate-in fade-in">
                    <AlertCircle className="w-4 h-4 text-rose-400 mr-2 flex-shrink-0" />
                    <span>{errorMsg}</span>
                </div>
            )}

            {/* Nút Hành Động Ca Làm */}
            <div>
                {currentVisualState === 'OUT_OF_ENERGY' ? (
                    <button
                        disabled
                        className="w-full py-3.5 rounded-2xl font-orbitron font-bold text-xs uppercase tracking-wider bg-slate-800/80 text-slate-400 border border-white/5 cursor-not-allowed flex items-center justify-center space-x-2"
                    >
                        <Zap className="w-4 h-4 text-amber-500" />
                        <span>HẾT THỂ LỰC (CẦN TỐI THIỂU 15⚡)</span>
                    </button>
                ) : currentVisualState === 'COOLDOWN' ? (
                    <button
                        disabled
                        className="w-full py-3.5 rounded-2xl font-orbitron font-bold text-xs uppercase tracking-wider bg-slate-800/80 text-slate-300 border border-white/10 cursor-not-allowed flex items-center justify-center space-x-2"
                    >
                        <Clock className="w-4 h-4 text-cyan-400 animate-spin" />
                        <span>NGHỈ GIỮA CA ({cooldownTimeLeft}S)</span>
                    </button>
                ) : (
                    <button
                        onClick={handleStartWork}
                        disabled={isWorking}
                        className="w-full py-3.5 rounded-2xl font-orbitron font-extrabold text-xs uppercase tracking-wider transition-all duration-200 shadow-xl flex items-center justify-center space-x-2 neon-btn-cyan shadow-glow-cyan active:scale-98 disabled:opacity-50 disabled:pointer-events-none"
                    >
                        {isWorking ? (
                            <>
                                <RotateCcw className="w-4 h-4 animate-spin" />
                                <span>ĐANG THỰC HIỆN CA LÀM...</span>
                            </>
                        ) : (
                            <>
                                <Zap className="w-4 h-4 text-amber-300 fill-amber-300" />
                                <span>BẮT ĐẦU CA LÀM (-15 ⚡)</span>
                            </>
                        )}
                    </button>
                )}
            </div>
        </div>
    );
}
