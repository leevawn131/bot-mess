import React, { useState, useEffect } from 'react';
import { useGame } from '../../context/GameContext';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../api/client';
import CyberJail from './CyberJail';
import { 
    Zap, 
    Coins, 
    Shield, 
    Crown, 
    Clock, 
    Skull, 
    Building, 
    Crosshair, 
    AlertTriangle, 
    CheckCircle2, 
    X,
    Lock,
    ArrowRight,
    ChevronRight,
    RotateCcw
} from 'lucide-react';

export default function RobberyModal({ onBack, onClose }) {
    const { profile, updateBalance, updateEnergy } = useGame();
    const { gameToken } = useAuth();
    const token = gameToken || localStorage.getItem('darkwin_game_session_token');

    const [activeTab, setActiveTab] = useState('bank'); // 'bank' | 'pvp'
    const [loadingStatus, setLoadingStatus] = useState(true);
    const [statusData, setStatusData] = useState(null);
    const [cooldownLeft, setCooldownLeft] = useState(0);

    // Trạng thái cướp bóc
    const [isRobbing, setIsRobbing] = useState(false);
    const [robResult, setRobResult] = useState(null);
    const [toastMsg, setToastMsg] = useState(null);

    // Tải dữ liệu trạng thái cướp bóc từ Backend
    const fetchStatus = async () => {
        if (!token) return;
        try {
            const res = await api.getRobberyStatus(token);
            if (res.success) {
                setStatusData(res);
                setCooldownLeft(res.cooldownSeconds || 0);
                if (res.currentEnergy !== undefined) {
                    updateEnergy(res.currentEnergy, res.maxEnergy);
                }
            }
        } catch (err) {
            console.error('Lỗi tải trạng thái cướp bóc:', err);
        } finally {
            setLoadingStatus(false);
        }
    };

    useEffect(() => {
        fetchStatus();
    }, [token]);

    // Đếm ngược thời gian Cooldown 180s
    useEffect(() => {
        if (cooldownLeft <= 0) return;
        const timer = setInterval(() => {
            setCooldownLeft(prev => Math.max(0, prev - 1));
        }, 1000);
        return () => clearInterval(timer);
    }, [cooldownLeft]);

    // Xử lý cướp ngân hàng
    const handleRobBank = async () => {
        if (isRobbing || !token) return;

        if (statusData?.inJail) {
            setToastMsg('🔒 Bạn đang ở tù! Không thể cướp lúc này.');
            return;
        }

        if (cooldownLeft > 0) {
            setToastMsg(`👮 Đang bị truy nã! Hãy chờ ${cooldownLeft}s.`);
            return;
        }

        const credits = profile?.credits ?? statusData?.userCredits ?? 0;
        if (credits < 10000) {
            setToastMsg('❌ Cần tối thiểu 10,000 Xu để chuẩn bị vũ khí!');
            return;
        }

        setIsRobbing(true);
        setRobResult(null);

        try {
            const res = await api.robBank(token);
            setRobResult({
                type: 'bank',
                ...res
            });

            if (res.newBalance !== undefined) {
                updateBalance(res.newBalance);
            }
            fetchStatus();
        } catch (err) {
            const errData = err.data || err.response?.data || {};
            if (errData.status === 'fail') {
                setRobResult({
                    type: 'bank',
                    ...errData
                });
                if (errData.newBalance !== undefined) {
                    updateBalance(errData.newBalance);
                }
                fetchStatus();
            } else {
                setToastMsg(errData.message || err.message || 'Lỗi khi đột kích ngân hàng.');
            }
        } finally {
            setIsRobbing(false);
        }
    };

    // Xử lý cướp PvP người chơi
    const handleRobPvp = async (target) => {
        if (isRobbing || !token) return;

        if (statusData?.inJail) {
            setToastMsg('🔒 Bạn đang ở tù! Không thể cướp lúc này.');
            return;
        }

        if (cooldownLeft > 0) {
            setToastMsg(`👮 Đang bị truy nã! Hãy chờ ${cooldownLeft}s.`);
            return;
        }

        const credits = profile?.credits ?? statusData?.userCredits ?? 0;
        if (credits < 1000) {
            setToastMsg('❌ Cần ít nhất 1,000 Xu làm lộ phí!');
            return;
        }

        setIsRobbing(true);
        setRobResult(null);

        try {
            const res = await api.robPvp(target.psid, token);
            setRobResult({
                type: 'pvp',
                targetName: target.name,
                ...res
            });

            if (res.newBalance !== undefined) {
                updateBalance(res.newBalance);
            }
            fetchStatus();
        } catch (err) {
            const errData = err.data || err.response?.data || {};
            if (errData.status === 'fail') {
                setRobResult({
                    type: 'pvp',
                    targetName: target.name,
                    ...errData
                });
                if (errData.newBalance !== undefined) {
                    updateBalance(errData.newBalance);
                }
                fetchStatus();
            } else {
                setToastMsg(errData.message || err.message || 'Lỗi khi trấn lột mục tiêu.');
            }
        } finally {
            setIsRobbing(false);
        }
    };

    // Đang tải dữ liệu ban đầu
    if (loadingStatus) {
        return (
            <div className="py-12 text-center space-y-3">
                <div className="w-10 h-10 border-2 border-rose-500 border-t-transparent rounded-full animate-spin mx-auto" />
                <p className="font-mono text-xs text-rose-300">Đang quét mạng lưới ngầm khu ổ chuột...</p>
            </div>
        );
    }

    // NẾU NGƯỜI CHƠI ĐANG Ở TÙ -> RENDER PHÒNG GIAM CYBER JAIL
    if (statusData?.inJail) {
        return (
            <CyberJail 
                jailUntil={statusData.jailUntil}
                remainingSeconds={statusData.remainingJailSeconds}
                reason={statusData.jailReason}
                onRefresh={fetchStatus}
                onClose={onClose}
            />
        );
    }

    const currentEnergy = profile?.energy ?? statusData?.currentEnergy ?? 100;
    const maxEnergy = profile?.max_energy ?? statusData?.maxEnergy ?? 100;
    const userCredits = profile?.credits ?? statusData?.userCredits ?? 0;
    const bankPool = statusData?.bankPool ?? 0;
    const targets = statusData?.targets ?? [];

    return (
        <div className="space-y-4 animate-in fade-in duration-200 select-none pb-2">

            {/* Toast cảnh báo lỗi */}
            {toastMsg && (
                <div className="p-2.5 rounded-xl bg-rose-950/90 border border-rose-500/70 text-rose-200 text-xs text-center font-medium shadow-lg animate-in slide-in-from-top">
                    {toastMsg}
                </div>
            )}

            {/* Header Chỉ Số Truy Nã & Thể Lực */}
            <div className="grid grid-cols-3 gap-2 p-2.5 rounded-2xl bg-slate-950/80 border border-white/10">
                {/* 1. Trạng Thái Truy Nã */}
                <div className="text-center border-r border-white/10 pr-2">
                    <span className="text-[9px] font-mono text-slate-400 block uppercase">Truy Nã</span>
                    {cooldownLeft > 0 ? (
                        <span className="font-orbitron font-bold text-xs text-rose-400 flex items-center justify-center space-x-1">
                            <Clock className="w-3 h-3 text-rose-500 animate-spin" />
                            <span>{cooldownLeft}s</span>
                        </span>
                    ) : (
                        <span className="font-orbitron font-bold text-xs text-emerald-400 flex items-center justify-center">
                            AN TOÀN
                        </span>
                    )}
                </div>

                {/* 2. Thể Lực Tiêu Hao */}
                <div className="text-center border-r border-white/10 pr-2">
                    <span className="text-[9px] font-mono text-slate-400 block uppercase">Thể Lực (-20⚡)</span>
                    <span className="font-orbitron font-bold text-xs text-cyan-300 flex items-center justify-center space-x-0.5">
                        <Zap className="w-3 h-3 text-cyan-400" />
                        <span>{currentEnergy}/{maxEnergy}⚡</span>
                    </span>
                </div>

                {/* 3. Số Dư Hiện Tại */}
                <div className="text-center">
                    <span className="text-[9px] font-mono text-slate-400 block uppercase">Số Dư Ví</span>
                    <span className="font-orbitron font-bold text-xs text-amber-300 truncate block">
                        {userCredits.toLocaleString('vi-VN')}
                    </span>
                </div>
            </div>

            {/* Hai Tab Chuyển Đổi (Ngân Hàng / PvP) */}
            <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-slate-900/90 border border-white/10">
                <button
                    onClick={() => { setActiveTab('bank'); setRobResult(null); }}
                    className={`flex items-center justify-center space-x-1.5 py-2 rounded-xl text-xs font-orbitron font-bold transition-all ${
                        activeTab === 'bank'
                            ? 'bg-gradient-to-r from-rose-600 to-amber-600 text-white shadow-glow-rose'
                            : 'text-slate-400 hover:text-white'
                    }`}
                >
                    <Building className="w-4 h-4" />
                    <span>KHO TIỀN NGÂN HÀNG</span>
                </button>

                <button
                    onClick={() => { setActiveTab('pvp'); setRobResult(null); }}
                    className={`flex items-center justify-center space-x-1.5 py-2 rounded-xl text-xs font-orbitron font-bold transition-all ${
                        activeTab === 'pvp'
                            ? 'bg-gradient-to-r from-rose-600 to-amber-600 text-white shadow-glow-rose'
                            : 'text-slate-400 hover:text-white'
                    }`}
                >
                    <Crosshair className="w-4 h-4" />
                    <span>TRẤN LỘT PVP ({targets.length})</span>
                </button>
            </div>

            {/* ============================================================= */}
            {/* HOẠT CẢNH KẾT QUẢ CƯỚP (RESULT MODAL BANNER)                  */}
            {/* ============================================================= */}
            {robResult && (
                <div className={`p-4 rounded-2xl border text-center space-y-2 animate-in zoom-in-95 duration-200 relative overflow-hidden shadow-2xl ${
                    robResult.status === 'success'
                        ? 'border-emerald-500/80 bg-emerald-950/40 shadow-glow-cyan'
                        : 'border-rose-500/80 bg-rose-950/40 shadow-glow-rose'
                }`}>
                    {/* Ảnh Động Kết Quả Pixel Art */}
                    <div className="relative w-full h-32 rounded-xl overflow-hidden border border-white/10 my-1">
                        <img 
                            src={robResult.status === 'success' ? '/assets/robbery/getaway_bike.gif' : '/assets/work/fail_police.gif'} 
                            alt="Result Scene"
                            onError={(e) => {
                                e.target.onerror = null;
                                e.target.src = robResult.status === 'success' ? 'https://i.giphy.com/media/lkceXNDw4Agryfrwz8/giphy.gif' : 'https://i.giphy.com/media/sNvE8TIQ5L9tG8I6Vv/giphy.gif';
                            }}
                            className="w-full h-full object-cover object-center"
                        />
                        <div className="absolute inset-0 crt-overlay pointer-events-none" />
                        <div className="absolute inset-0 cinematic-vignette pointer-events-none" />
                    </div>

                    {robResult.status === 'success' ? (
                        <>
                            <div className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full bg-emerald-950/90 border border-emerald-500/50 text-emerald-300 text-[10px] font-mono font-bold tracking-widest uppercase">
                                💰 CƯỚP THÀNH CÔNG!
                            </div>
                            <div className="flex items-center justify-center space-x-1 font-orbitron font-black text-2xl text-emerald-300 drop-shadow-[0_0_12px_rgba(16,185,129,0.8)]">
                                <span>+{robResult.netGain?.toLocaleString('vi-VN')}</span>
                                <span className="text-xs font-mono">XU</span>
                            </div>
                            <p className="text-xs text-slate-300">
                                {robResult.message}
                            </p>
                            <div className="text-[10px] text-slate-400 font-mono">
                                Lấy: {robResult.stolenAmount?.toLocaleString('vi-VN')} Xu • Thuế Boss (8%): -{robResult.taxAmount?.toLocaleString('vi-VN')} Xu
                            </div>
                        </>
                    ) : (
                        <>
                            <div className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full bg-rose-950/90 border border-rose-500/50 text-rose-300 text-[10px] font-mono font-bold tracking-widest uppercase">
                                🚔 BỊ CẢNH SÁT TÚM GỌN!
                            </div>
                            <div className="flex items-center justify-center space-x-1 font-orbitron font-black text-2xl text-rose-400 drop-shadow-[0_0_12px_rgba(244,63,94,0.8)]">
                                <span>-{robResult.fine?.toLocaleString('vi-VN')}</span>
                                <span className="text-xs font-mono">XU</span>
                            </div>
                            <p className="text-xs text-rose-200">
                                {robResult.message || `Cướp thất bại, bị phạt và đưa vào trại giam!`}
                            </p>
                            <button
                                onClick={fetchStatus}
                                className="mt-2 px-4 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold font-orbitron shadow-md active:scale-95 transition-all inline-flex items-center space-x-1"
                            >
                                <Lock className="w-3.5 h-3.5" />
                                <span>VÀO PHÒNG GIAM NGAY</span>
                            </button>
                        </>
                    )}
                </div>
            )}

            {/* ============================================================= */}
            {/* TAB 1: ĐỘT KÍCH NGÂN HÀNG (BANK HEIST)                         */}
            {/* ============================================================= */}
            {activeTab === 'bank' && (
                <div className="space-y-3 animate-in fade-in duration-200">
                    {/* Bối Cảnh Két Sắt Khổng Lồ */}
                    <div className="relative w-full h-44 rounded-2xl overflow-hidden border border-amber-500/40 shadow-xl group">
                        <img 
                            src="/assets/robbery/bank_vault.gif" 
                            alt="Bank Vault"
                            onError={(e) => {
                                e.target.onerror = null;
                                e.target.src = 'https://i.giphy.com/media/ftSdTu0RleV8d82Aa3/giphy.gif';
                            }}
                            className="w-full h-full object-cover object-center filter saturate-125"
                        />
                        <div className="absolute inset-0 crt-overlay pointer-events-none" />
                        <div className="absolute inset-0 cinematic-vignette pointer-events-none" />

                        {/* Thông tin kho bạc đè lên đáy ảnh */}
                        <div className="absolute inset-x-0 bottom-0 p-3 bg-gradient-to-t from-black/95 via-black/70 to-transparent flex items-end justify-between">
                            <div>
                                <span className="text-[10px] font-mono text-amber-300 block uppercase tracking-wider">
                                    TỔNG KHO BẠC NGÂN HÀNG
                                </span>
                                <div className="font-orbitron font-black text-xl text-amber-400 drop-shadow-[0_0_10px_rgba(245,158,11,0.8)]">
                                    {bankPool.toLocaleString('vi-VN')} <span className="text-xs font-mono">XU</span>
                                </div>
                            </div>
                            <span className="px-2 py-0.5 rounded bg-rose-950/80 border border-rose-500/50 text-[10px] font-mono text-rose-300">
                                CƯỚP ĐƯỢC: 5% - 15%
                            </span>
                        </div>
                    </div>

                    {/* Bảng Quy Tắc & Rủi Ro Cảnh Báo */}
                    <div className="p-3 rounded-2xl bg-slate-950/80 border border-white/10 space-y-1.5 text-xs text-slate-300">
                        <div className="flex items-center justify-between text-[11px] font-mono">
                            <span className="text-slate-400">Tỷ lệ thành công:</span>
                            <span className="font-bold text-amber-400">19% (Boss: 100%)</span>
                        </div>
                        <div className="flex items-center justify-between text-[11px] font-mono">
                            <span className="text-slate-400">Điều kiện vốn:</span>
                            <span className="font-bold text-slate-200">Tối thiểu 10,000 Xu</span>
                        </div>
                        <div className="flex items-center justify-between text-[11px] font-mono">
                            <span className="text-slate-400">Hình phạt thất bại:</span>
                            <span className="font-bold text-rose-400">Phạt 100K Xu + Tù 1 Giờ</span>
                        </div>
                    </div>

                    {/* Nút Kích Hoạt Đột Kích */}
                    <button
                        onClick={handleRobBank}
                        disabled={isRobbing || cooldownLeft > 0 || currentEnergy < 20}
                        className={`w-full py-3 rounded-2xl font-orbitron font-extrabold text-sm uppercase tracking-wider flex items-center justify-center space-x-2 transition-all shadow-xl active:scale-98 ${
                            cooldownLeft > 0 || currentEnergy < 20
                                ? 'bg-slate-800 text-slate-500 border border-white/10 cursor-not-allowed'
                                : 'bg-gradient-to-r from-rose-600 via-red-500 to-amber-600 text-white border border-rose-400/50 hover:brightness-110 shadow-glow-rose'
                        }`}
                    >
                        {isRobbing ? (
                            <span className="flex items-center space-x-2">
                                <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                <span>ĐANG PHÁ KHO BẠC...</span>
                            </span>
                        ) : cooldownLeft > 0 ? (
                            <span>ĐANG BỊ TRUY NÃ ({cooldownLeft}S)</span>
                        ) : currentEnergy < 20 ? (
                            <span>KHÔNG ĐỦ 20 THỂ LỰC</span>
                        ) : (
                            <span className="flex items-center space-x-1.5">
                                <Skull className="w-4 h-4" />
                                <span>ĐỘT KÍCH KHO TIỀN (-20⚡)</span>
                            </span>
                        )}
                    </button>
                </div>
            )}

            {/* ============================================================= */}
            {/* TAB 2: SĂN LÙNG ĐẠI GIA (TRẤN LỘT PVP)                        */}
            {/* ============================================================= */}
            {activeTab === 'pvp' && (
                <div className="space-y-3 animate-in fade-in duration-200">
                    <div className="flex items-center justify-between text-xs px-1">
                        <span className="text-slate-400 font-mono uppercase text-[10px]">
                            TOP ĐẠI GIA CÓ THỂ TRẤN LỘT (TỶ LỆ THẮNG: 30%)
                        </span>
                        <span className="text-amber-400 font-bold text-[10px]">
                            CƯỚP 10% - 20%
                        </span>
                    </div>

                    {targets.length === 0 ? (
                        <div className="p-8 rounded-2xl bg-slate-950/60 border border-white/10 text-center space-y-2">
                            <Skull className="w-8 h-8 text-slate-600 mx-auto" />
                            <p className="text-xs text-slate-400">
                                Chưa tìm thấy mục tiêu khả nghi nào có trên 1,000 Xu trong nhóm chat!
                            </p>
                        </div>
                    ) : (
                        <div className="space-y-2 max-h-[320px] overflow-y-auto pr-1">
                            {targets.map((target) => (
                                <div 
                                    key={target.psid}
                                    className="p-2.5 rounded-2xl bg-slate-950/80 border border-white/10 hover:border-rose-500/40 transition-all flex items-center justify-between group"
                                >
                                    <div className="flex items-center space-x-2.5 min-w-0">
                                        <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-purple-500/30 to-rose-500/30 border border-white/15 flex items-center justify-center font-bold text-xs text-white shrink-0">
                                            {target.name?.charAt(0)?.toUpperCase() || 'U'}
                                        </div>
                                        <div className="min-w-0">
                                            <div className="flex items-center space-x-1.5">
                                                <span className="font-bold text-xs text-slate-200 truncate block">
                                                    {target.name}
                                                </span>
                                                {target.hasVIP && (
                                                    <span className="px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 text-[9px] font-bold border border-amber-500/40 flex items-center shrink-0">
                                                        <Crown className="w-2.5 h-2.5 mr-0.5" /> VIP
                                                    </span>
                                                )}
                                                {target.hasShield && (
                                                    <span className="px-1.5 py-0.2 rounded bg-cyan-500/20 text-cyan-300 text-[9px] font-bold border border-cyan-500/40 flex items-center shrink-0">
                                                        <Shield className="w-2.5 h-2.5 mr-0.5" /> {target.shieldUses}
                                                    </span>
                                                )}
                                            </div>
                                            <div className="flex items-center space-x-1 text-[11px] font-mono text-amber-300">
                                                <Coins className="w-3 h-3 text-amber-400" />
                                                <span>{target.credits.toLocaleString('vi-VN')} Xu</span>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Nút Trấn Lột */}
                                    <button
                                        onClick={() => handleRobPvp(target)}
                                        disabled={isRobbing || cooldownLeft > 0 || currentEnergy < 20}
                                        className={`px-3 py-1.5 rounded-xl font-orbitron font-bold text-[10px] uppercase tracking-wider flex items-center space-x-1 transition-all shrink-0 active:scale-95 ${
                                            cooldownLeft > 0 || currentEnergy < 20
                                                ? 'bg-slate-800 text-slate-500 cursor-not-allowed'
                                                : 'bg-rose-600 hover:bg-rose-500 text-white shadow-md'
                                        }`}
                                    >
                                        <span>TRẤN LỘT</span>
                                        <ArrowRight className="w-3 h-3" />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}

                    <p className="text-[10px] text-slate-400 font-mono text-center pt-1">
                        ⚠️ Thất bại khi cướp người khác sẽ bị phạt 2,000 Xu (cướp Boss phạt 10,000 Xu) & vào tù 3 phút.
                    </p>
                </div>
            )}

        </div>
    );
}
