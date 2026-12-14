import React, { useState, useEffect } from 'react';
import { useGame } from '../../context/GameContext';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../api/client';
import WorkShift from './WorkShift';
import RobberyModal from './RobberyModal';
import { 
    X, 
    Zap, 
    Coins, 
    Calendar, 
    Briefcase, 
    Skull, 
    Crown, 
    Sparkles, 
    Clock, 
    ChevronRight, 
    ArrowLeft,
    CheckCircle2,
    AlertTriangle,
    ShieldAlert
} from 'lucide-react';

export default function EarnHubDrawer({ isOpen, onClose, onRewardClaimed }) {
    const { profile, updateBalance, updateEnergy } = useGame();
    const { gameToken } = useAuth();

    // Mode trong Drawer: 'MENU' | 'WORK' | 'CHECKIN_SUCCESS'
    const [subView, setSubView] = useState('MENU');
    const [overview, setOverview] = useState(null);
    const [loadingCheckin, setLoadingCheckin] = useState(false);
    const [checkinResult, setCheckinResult] = useState(null);
    const [toastMsg, setToastMsg] = useState(null);

    const token = gameToken || localStorage.getItem('darkwin_game_session_token');

    // Tải thông tin tổng quan khi mở Drawer
    const fetchOverview = () => {
        if (!token) return;
        api.getRewardsOverview(token).then(res => {
            if (res.success) {
                setOverview(res);
                if (res.currentEnergy !== undefined) {
                    updateEnergy(res.currentEnergy, res.maxEnergy);
                }
            }
        }).catch(() => {});
    };

    useEffect(() => {
        if (isOpen) {
            fetchOverview();
            setSubView('MENU');
            setCheckinResult(null);
            setToastMsg(null);
        }
    }, [isOpen]);

    // Xử lý Điểm Danh Hàng Ngày
    const handleDailyCheckin = async () => {
        if (!token || loadingCheckin) return;
        
        if (overview && !overview.canCheckin) {
            setToastMsg('Bạn đã điểm danh hôm nay rồi! Hẹn gặp lại ngày mai nhé.');
            setTimeout(() => setToastMsg(null), 3000);
            return;
        }

        setLoadingCheckin(true);
        try {
            const res = await api.claimDailyCheckin(token);
            if (res.success) {
                setCheckinResult(res);
                setSubView('CHECKIN_SUCCESS');
                if (res.newBalance !== undefined) {
                    updateBalance(res.newBalance);
                }
                fetchOverview();
                if (onRewardClaimed) onRewardClaimed();
            } else {
                setToastMsg(res.message || 'Chưa thể điểm danh lúc này.');
                setTimeout(() => setToastMsg(null), 3500);
            }
        } catch (err) {
            setToastMsg(err.message || 'Lỗi kết nối khi điểm danh.');
            setTimeout(() => setToastMsg(null), 3500);
        } finally {
            setLoadingCheckin(false);
        }
    };

    if (!isOpen) return null;

    const currentEnergy = profile?.energy ?? overview?.currentEnergy ?? 100;
    const maxEnergy = profile?.max_energy ?? overview?.maxEnergy ?? 100;
    const currentCredits = profile?.credits ?? overview?.credits ?? 0;
    const canCheckin = overview?.canCheckin ?? true;
    const isWorkCooldown = overview?.inWorkCooldown ?? false;

    return (
        <div className="fixed inset-0 z-50 flex flex-col justify-end">
            {/* Backdrop làm mờ có click-outside */}
            <div 
                onClick={onClose}
                className="fixed inset-0 bg-black/70 backdrop-blur-sm transition-opacity animate-in fade-in duration-300" 
            />

            {/* Bottom Sheet Drawer Panel */}
            <div className="relative w-full max-w-[480px] mx-auto bg-[#0b1326]/95 backdrop-blur-2xl border-t border-cyan-500/40 rounded-t-3xl p-5 shadow-[0_-10px_35px_rgba(0,0,0,0.8)] z-10 transition-transform duration-300 ease-out animate-in slide-in-from-bottom max-h-[90vh] flex flex-col overflow-hidden">
                
                {/* Thanh gạt kéo đóng ở trên cùng */}
                <div 
                    onClick={onClose}
                    className="w-12 h-1.5 bg-slate-600/80 hover:bg-slate-400 rounded-full mx-auto mb-3 cursor-pointer transition-colors"
                />

                {/* Header Drawer */}
                <div className="flex items-center justify-between pb-3 border-b border-white/10 mb-4">
                    <div className="flex items-center space-x-2">
                        {subView !== 'MENU' && (
                            <button
                                onClick={() => setSubView('MENU')}
                                className="p-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 active:scale-95 transition-all mr-1"
                            >
                                <ArrowLeft className="w-4 h-4" />
                            </button>
                        )}
                        <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-amber-500 to-rose-500 flex items-center justify-center text-white shadow-glow-amber">
                            <Sparkles className="w-4 h-4" />
                        </div>
                        <div>
                            <h2 className="font-orbitron font-extrabold text-sm text-slate-100 uppercase tracking-wide">
                                {subView === 'WORK' ? 'SÂN KHẤU CA LÀM VIỆC' : subView === 'ROBBERY' ? 'KHU Ổ CHUỘT CƯỚP BÓC' : subView === 'CHECKIN_SUCCESS' ? 'ĐIỂM DANH THÀNH CÔNG' : 'TRUNG TÂM PHÚC LỢI & CÀY XU'}
                            </h2>
                            <p className="text-[10px] text-slate-400 font-mono">
                                {subView === 'ROBBERY' ? 'ĐỘT KÍCH NGÂN HÀNG & TRẤN LỘT' : 'NHẬN XU MIỄN PHÍ MỖI NGÀY'}
                            </p>
                        </div>
                    </div>

                    <button
                        onClick={onClose}
                        className="p-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition-all active:scale-95"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Thanh Trạng Thái Nhanh (Thể lực + Số dư Xu) */}
                <div className="grid grid-cols-2 gap-3 mb-4 p-3 rounded-2xl bg-slate-950/70 border border-white/5">
                    <div className="flex items-center space-x-2.5">
                        <div className="w-8 h-8 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
                            <Zap className="w-4 h-4" />
                        </div>
                        <div>
                            <span className="text-[10px] font-mono text-slate-400 block uppercase">Thể Lực</span>
                            <span className="font-orbitron font-bold text-xs text-cyan-300">
                                {currentEnergy}/{maxEnergy}⚡
                            </span>
                        </div>
                    </div>

                    <div className="flex items-center space-x-2.5">
                        <div className="w-8 h-8 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
                            <Coins className="w-4 h-4" />
                        </div>
                        <div>
                            <span className="text-[10px] font-mono text-slate-400 block uppercase">Số Dư Xu</span>
                            <span className="font-orbitron font-bold text-xs text-amber-300">
                                {currentCredits.toLocaleString('vi-VN')}
                            </span>
                        </div>
                    </div>
                </div>

                {/* Toast thông báo nhanh nếu có */}
                {toastMsg && (
                    <div className="mb-3 p-2.5 rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-200 text-xs flex items-center animate-in fade-in">
                        <AlertTriangle className="w-4 h-4 text-amber-400 mr-2 flex-shrink-0" />
                        <span>{toastMsg}</span>
                    </div>
                )}

                {/* Scrollable Content Area */}
                <div className="overflow-y-auto flex-1 pr-0.5 space-y-3 pb-2">
                    
                    {/* ======================================================= */}
                    {/* VIEW 1: MENU 3 THẺ DANH MỤC PHÚC LỢI */}
                    {/* ======================================================= */}
                    {subView === 'MENU' && (
                        <div className="space-y-3 animate-in fade-in duration-200">
                            
                            {/* Card 1: Điểm Danh Hàng Ngày */}
                            <div 
                                onClick={handleDailyCheckin}
                                className={`p-4 rounded-2xl border transition-all cursor-pointer relative overflow-hidden group ${
                                    canCheckin 
                                        ? 'bg-gradient-to-r from-emerald-950/40 via-slate-900/60 to-slate-900/40 border-emerald-500/40 hover:border-emerald-400 shadow-[0_0_15px_rgba(16,185,129,0.15)] active:scale-98'
                                        : 'bg-slate-900/40 border-white/5 opacity-80 cursor-default'
                                }`}
                            >
                                <div className="flex items-start justify-between">
                                    <div className="flex items-center space-x-3">
                                        <div className={`w-11 h-11 rounded-2xl flex items-center justify-center text-xl ${
                                            canCheckin ? 'bg-emerald-500/20 border border-emerald-400/50 text-emerald-300' : 'bg-slate-800 text-slate-500'
                                        }`}>
                                            📅
                                        </div>
                                        <div>
                                            <div className="flex items-center space-x-2">
                                                <h3 className="font-orbitron font-bold text-sm text-slate-100 group-hover:text-emerald-300 transition-colors">
                                                    Điểm Danh Hàng Ngày
                                                </h3>
                                                {canCheckin && (
                                                    <span className="flex h-2 w-2 relative">
                                                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                                                        <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-[11px] text-slate-400 mt-0.5">
                                                Nhận ngẫu nhiên 10.000 - 50.000 Xu (VIP x2)
                                            </p>
                                        </div>
                                    </div>

                                    {canCheckin ? (
                                        <button 
                                            disabled={loadingCheckin}
                                            className="px-3 py-1.5 rounded-xl font-orbitron font-bold text-[11px] bg-emerald-500 text-slate-950 hover:bg-emerald-400 shadow-glow-cyan active:scale-95 transition-all flex items-center space-x-1"
                                        >
                                            <span>{loadingCheckin ? '...' : 'NHẬN NGAY'}</span>
                                        </button>
                                    ) : (
                                        <span className="px-2.5 py-1 rounded-xl font-mono text-[10px] bg-white/5 border border-white/10 text-slate-400 flex items-center">
                                            <CheckCircle2 className="w-3 h-3 text-emerald-400 mr-1" /> ĐÃ NHẬN
                                        </span>
                                    )}
                                </div>
                            </div>

                            {/* Card 2: Ca Làm Việc (Cày Cuốc) */}
                            <div 
                                onClick={() => setSubView('WORK')}
                                className="p-4 rounded-2xl bg-gradient-to-r from-cyan-950/40 via-slate-900/60 to-slate-900/40 border border-cyan-500/40 hover:border-cyan-400 shadow-[0_0_15px_rgba(6,182,212,0.15)] transition-all cursor-pointer group active:scale-98 relative overflow-hidden"
                            >
                                <div className="flex items-start justify-between">
                                    <div className="flex items-center space-x-3">
                                        <div className="w-11 h-11 rounded-2xl bg-cyan-500/20 border border-cyan-400/50 flex items-center justify-center text-xl text-cyan-300">
                                            💼
                                        </div>
                                        <div>
                                            <div className="flex items-center space-x-2">
                                                <h3 className="font-orbitron font-bold text-sm text-slate-100 group-hover:text-cyan-300 transition-colors">
                                                    Ca Làm Việc (Cày Cuốc)
                                                </h3>
                                                {!isWorkCooldown && currentEnergy >= 15 && (
                                                    <span className="flex h-2 w-2 relative">
                                                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-cyan-400 opacity-75" />
                                                        <span className="relative inline-flex rounded-full h-2 w-2 bg-cyan-500" />
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-[11px] text-slate-400 mt-0.5">
                                                Tiêu tốn 15⚡ | Thưởng tăng ca, găng tay & VIP
                                            </p>
                                        </div>
                                    </div>

                                    <div className="flex items-center space-x-1">
                                        {isWorkCooldown ? (
                                            <span className="px-2 py-1 rounded-xl bg-slate-800 border border-white/10 text-slate-300 font-mono text-[10px] flex items-center">
                                                <Clock className="w-3 h-3 text-cyan-400 mr-1" />
                                                {overview?.workCooldownSeconds || 60}s
                                            </span>
                                        ) : (
                                            <span className="px-2.5 py-1 rounded-xl font-orbitron font-bold text-[10px] bg-cyan-500/20 border border-cyan-400/40 text-cyan-300">
                                                SẴN SÀNG
                                            </span>
                                        )}
                                        <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-cyan-300 group-hover:translate-x-0.5 transition-all" />
                                    </div>
                                </div>
                            </div>

                            {/* Card 3: Khu Ổ Chuột (Cướp Bóc) */}
                            <div 
                                onClick={() => {
                                    setSubView('ROBBERY');
                                }}
                                className="p-4 rounded-2xl bg-gradient-to-r from-rose-950/40 via-slate-900/70 to-slate-900/50 border border-rose-500/40 hover:border-rose-400/70 transition-all cursor-pointer group active:scale-98 relative overflow-hidden shadow-md"
                            >
                                <div className="flex items-start justify-between">
                                    <div className="flex items-center space-x-3">
                                        <div className="w-11 h-11 rounded-2xl bg-rose-500/20 border border-rose-500/50 flex items-center justify-center text-xl text-rose-300 group-hover:scale-105 transition-transform shadow-glow-rose">
                                            🥷
                                        </div>
                                        <div>
                                            <div className="flex items-center space-x-2">
                                                <h3 className="font-orbitron font-bold text-sm text-slate-100 group-hover:text-rose-300 transition-colors">
                                                    Khu Ổ Chuột (Cướp Bóc)
                                                </h3>
                                                <span className="px-1.5 py-0.2 rounded bg-rose-500/20 text-rose-400 text-[9px] font-bold border border-rose-500/40">
                                                    Nguy cơ tù
                                                </span>
                                            </div>
                                            <p className="text-[11px] text-slate-400 mt-0.5">
                                                Đột kích kho ngân hàng & săn lùng đại gia
                                            </p>
                                        </div>
                                    </div>

                                    <div className="flex items-center space-x-1.5">
                                        <span className="px-2.5 py-1 rounded-xl font-orbitron font-bold text-[10px] bg-rose-500/20 border border-rose-400/40 text-rose-300">
                                            ĐỘT KÍCH
                                        </span>
                                        <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-rose-300 group-hover:translate-x-0.5 transition-all" />
                                    </div>
                                </div>
                            </div>

                        </div>
                    )}

                    {/* ======================================================= */}
                    {/* VIEW 2: MODAL SÂN KHẤU LÀM VIỆC (WORK SHIFT) */}
                    {/* ======================================================= */}
                    {subView === 'WORK' && (
                        <div className="space-y-3 animate-in slide-in-from-right duration-200">
                            <WorkShift />
                        </div>
                    )}

                    {/* ======================================================= */}
                    {/* VIEW 3: MODAL CƯỚP BÓC & NHÀ TÙ (ROBBERY & CYBER JAIL)  */}
                    {/* ======================================================= */}
                    {subView === 'ROBBERY' && (
                        <div className="space-y-3 animate-in slide-in-from-right duration-200">
                            <RobberyModal 
                                onBack={() => setSubView('MENU')} 
                                onClose={onClose} 
                            />
                        </div>
                    )}

                    {/* ======================================================= */}
                    {/* VIEW 3: THÔNG BÁO ĐIỂM DANH THÀNH CÔNG */}
                    {/* ======================================================= */}
                    {subView === 'CHECKIN_SUCCESS' && checkinResult && (
                        <div className="p-5 rounded-3xl bg-slate-950/80 border border-emerald-500/50 text-center space-y-3 animate-in zoom-in-95 duration-200 shadow-glow-cyan">
                            <div className="w-16 h-16 rounded-2xl bg-emerald-500/20 border border-emerald-400 mx-auto flex items-center justify-center text-3xl shadow-glow-cyan">
                                🎉
                            </div>
                            <div>
                                <h3 className="font-orbitron font-extrabold text-base text-emerald-300 uppercase">
                                    ĐIỂM DANH THÀNH CÔNG!
                                </h3>
                                <p className="text-xs text-slate-300 mt-1">
                                    {checkinResult.message}
                                </p>
                            </div>

                            <div className="flex items-center justify-center space-x-1.5 my-2">
                                <Coins className="w-6 h-6 text-amber-400 animate-bounce" />
                                <span className="font-orbitron font-black text-2xl text-amber-300">
                                    +{checkinResult.reward?.toLocaleString('vi-VN')}
                                </span>
                                <span className="text-xs font-mono font-bold text-amber-400">XU</span>
                            </div>

                            {checkinResult.hasVIP && (
                                <div className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300 text-xs font-bold">
                                    <Crown className="w-3.5 h-3.5" />
                                    <span>VIP Bonus: Đã nhân đôi x2 phần thưởng!</span>
                                </div>
                            )}

                            <div className="pt-2">
                                <button
                                    onClick={() => setSubView('MENU')}
                                    className="w-full py-3 rounded-2xl font-orbitron font-bold text-xs uppercase tracking-wider bg-emerald-500 text-slate-950 hover:bg-emerald-400 shadow-glow-cyan transition-all active:scale-95"
                                >
                                    TIẾP TỤC
                                </button>
                            </div>
                        </div>
                    )}

                </div>
            </div>
        </div>
    );
}
