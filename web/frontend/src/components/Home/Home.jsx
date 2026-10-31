import React, { useState, useEffect } from 'react';
import { useGame } from '../../context/GameContext';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../api/client';
import EarnHubDrawer from './EarnHubDrawer';
import { 
    Coins, 
    Zap, 
    Crown, 
    RefreshCw, 
    CheckCircle2, 
    Flame, 
    Dices, 
    Sparkles, 
    Fish, 
    ChevronRight, 
    Gift,
    Clock
} from 'lucide-react';

export default function Home({ onSelectGame }) {
    const { profile, loading, refreshProfile } = useGame();
    const { gameToken } = useAuth();

    const [isEarnHubOpen, setIsEarnHubOpen] = useState(false);
    const [overview, setOverview] = useState(null);

    const token = gameToken || localStorage.getItem('darkwin_game_session_token');

    // Tải tổng quan phúc lợi để hiển thị chấm đỏ thông báo
    const loadOverview = () => {
        if (!token) return;
        api.getRewardsOverview(token).then(res => {
            if (res.success) {
                setOverview(res);
            }
        }).catch(() => {});
    };

    useEffect(() => {
        loadOverview();
    }, [gameToken]);

    const credits = profile?.credits || 0;
    const isVIP = Boolean(profile?.has_vip);
    const energy = profile?.energy ?? overview?.currentEnergy ?? 100;
    const maxEnergy = profile?.max_energy ?? overview?.maxEnergy ?? 100;
    const energyPercent = Math.min(100, Math.max(0, Math.round((energy / maxEnergy) * 100)));

    // Chấm đỏ nhấp nháy nếu chưa điểm danh hoặc ca làm việc đã sẵn sàng
    const hasUnclaimedRewards = overview?.hasUnclaimedRewards ?? true;

    return (
        <div className="space-y-4 animate-in fade-in duration-300">
            {/* 1. Thẻ Trạng Thái & Tài Sản Người Chơi */}
            <div className="glass-panel rounded-3xl p-5 border border-purple-500/30 relative overflow-hidden shadow-2xl">
                <div className="absolute top-0 right-0 w-36 h-36 rounded-full bg-purple-500/15 blur-2xl pointer-events-none" />

                <div className="flex items-start justify-between relative z-10">
                    <div className="flex items-center space-x-3">
                        <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-purple-600 via-indigo-600 to-cyan-500 flex items-center justify-center text-white font-orbitron font-extrabold text-lg shadow-glow-purple">
                            {profile?.name?.charAt(0)?.toUpperCase() || 'U'}
                        </div>
                        <div>
                            <div className="flex items-center space-x-1.5">
                                <h2 className="font-bold text-sm text-slate-100">
                                    {profile?.name || 'Chiến Binh'}
                                </h2>
                                {isVIP && (
                                    <span className="px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold border border-amber-500/30 flex items-center">
                                        <Crown className="w-3 h-3 mr-0.5" /> VIP
                                    </span>
                                )}
                            </div>
                            <span className="text-[11px] text-slate-400 font-mono">
                                UID: {profile?.psid}
                            </span>
                        </div>
                    </div>

                    <button
                        onClick={() => {
                            refreshProfile();
                            loadOverview();
                        }}
                        disabled={loading}
                        title="Làm mới trạng thái"
                        className="p-2 rounded-xl text-slate-400 hover:text-cyan-300 hover:bg-white/5 active:scale-95 transition-all"
                    >
                        <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-cyan-400' : ''}`} />
                    </button>
                </div>

                {/* Ô Số Dư Xu & Cấp Độ */}
                <div className="mt-4 p-4 rounded-2xl bg-slate-950/60 border border-white/5 flex items-center justify-between">
                    <div>
                        <span className="text-[10px] uppercase font-mono text-slate-400 tracking-wider block">
                            SỐ DƯ SERVER NÀY
                        </span>
                        <div className="flex items-center space-x-1.5 mt-1">
                            <Coins className="w-5 h-5 text-amber-400 flex-shrink-0" />
                            <span className="font-orbitron font-extrabold text-xl text-amber-300 tracking-wide">
                                {credits.toLocaleString('vi-VN')}
                            </span>
                            <span className="text-xs font-semibold text-amber-400/80">XU</span>
                        </div>
                    </div>

                    <div className="text-right">
                        <span className="text-[10px] uppercase font-mono text-slate-400 tracking-wider block">
                            CẤP ĐỘ
                        </span>
                        <span className="font-orbitron font-extrabold text-lg text-cyan-300">
                            LV.{profile?.level || 1}
                        </span>
                    </div>
                </div>

                {/* Thanh Năng Lượng (Energy Bar) */}
                <div className="mt-3">
                    <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1 font-mono">
                        <span className="flex items-center text-cyan-300">
                            <Zap className="w-3.5 h-3.5 mr-1 text-cyan-400" /> Thể Lực
                        </span>
                        <span>{energy}/{maxEnergy}</span>
                    </div>
                    <div className="w-full h-2 bg-slate-900 rounded-full overflow-hidden border border-white/5">
                        <div
                            className="h-full bg-gradient-to-r from-cyan-500 to-emerald-400 rounded-full transition-all duration-500"
                            style={{ width: `${energyPercent}%` }}
                        />
                    </div>
                </div>
            </div>

            {/* 2. Banner Máy Chủ Đã Kết Nối */}
            <div className="p-3.5 rounded-2xl bg-emerald-950/40 border border-emerald-500/30 text-emerald-300 text-xs flex items-center justify-between">
                <div className="flex items-center space-x-2">
                    <CheckCircle2 className="w-4 h-4 flex-shrink-0 text-emerald-400" />
                    <span>Đã kết nối: <strong className="text-white">{profile?.server_name}</strong></span>
                </div>
                <span className="text-[10px] font-mono text-emerald-400 bg-emerald-900/40 px-2 py-0.5 rounded-full border border-emerald-500/30">
                    LIVE
                </span>
            </div>

            {/* ============================================================= */}
            {/* 3. HERO BANNER: NÚT KÍCH HOẠT TRUNG TÂM CÀY XU / KIẾM TIỀN    */}
            {/* ============================================================= */}
            <div 
                onClick={() => setIsEarnHubOpen(true)}
                className="relative p-4 rounded-3xl bg-gradient-to-r from-amber-950/50 via-slate-900/80 to-purple-950/50 border border-amber-500/50 shadow-glow-amber hover:border-amber-400 cursor-pointer active:scale-98 transition-all overflow-hidden group select-none"
            >
                {/* Ambient Glows */}
                <div className="absolute top-0 right-0 w-32 h-32 bg-amber-500/15 rounded-full blur-2xl pointer-events-none" />
                <div className="absolute bottom-0 left-0 w-32 h-32 bg-purple-500/15 rounded-full blur-2xl pointer-events-none" />

                <div className="flex items-center justify-between relative z-10">
                    <div className="flex items-center space-x-3.5">
                        {/* Icon Tia Sét Đung Đưa Nhẹ */}
                        <div className="relative">
                            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-amber-400 to-amber-600 flex items-center justify-center text-slate-950 shadow-lg shadow-amber-500/30 group-hover:scale-105 transition-transform">
                                <Zap className="w-6 h-6 fill-slate-950 animate-bounce" />
                            </div>

                            {/* Chấm Đỏ Nhấp Nháy Thông Báo Phần Thưởng */}
                            {hasUnclaimedRewards && (
                                <span className="absolute -top-1 -right-1 flex h-3.5 w-3.5">
                                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75" />
                                    <span className="relative inline-flex rounded-full h-3.5 w-3.5 bg-rose-500 border-2 border-slate-900" />
                                </span>
                            )}
                        </div>

                        <div>
                            <div className="flex items-center space-x-2">
                                <h3 className="font-orbitron font-extrabold text-sm text-amber-300 tracking-wide uppercase group-hover:text-amber-200 transition-colors">
                                    KHU CÀY XU / KIẾM TIỀN MIỄN PHÍ
                                </h3>
                            </div>
                            <p className="text-[11px] text-slate-300 mt-0.5">
                                Điểm danh mỗi ngày • Ca làm việc • Cướp bóc
                            </p>
                        </div>
                    </div>

                    <div className="flex items-center space-x-1 pl-2">
                        <span className="text-[11px] font-orbitron font-bold text-amber-400 hidden xs:inline">
                            MỞ HUB
                        </span>
                        <ChevronRight className="w-5 h-5 text-amber-400 group-hover:translate-x-1 transition-transform" />
                    </div>
                </div>
            </div>

            {/* 4. Đấu Trường Minigame (Vào chơi nhanh) */}
            <div>
                <div className="flex items-center justify-between mb-3 px-1">
                    <h3 className="font-orbitron text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center space-x-1.5">
                        <Flame className="w-4 h-4 text-amber-400" />
                        <span>ĐẤU TRƯỜNG MINIGAME</span>
                    </h3>
                    <span className="text-[10px] font-mono text-cyan-400">
                        CHỌN TRÒ CHƠI
                    </span>
                </div>

                <div className="grid grid-cols-2 gap-3">
                    {/* Card 1: Tài Xỉu 3D Live */}
                    <div
                        onClick={() => onSelectGame('taixiu')}
                        className="glass-card-interactive rounded-2xl p-4 border border-rose-500/30 hover:border-rose-400/60 relative overflow-hidden group cursor-pointer active:scale-95"
                    >
                        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-rose-500 to-amber-500 text-white flex items-center justify-center mb-3 shadow-glow-rose">
                            <Dices className="w-5 h-5" />
                        </div>
                        <h4 className="font-bold text-sm text-slate-100 group-hover:text-rose-300 transition-colors">
                            Tài Xỉu Live
                        </h4>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                            Phòng đồng bộ 45s, live chat
                        </p>
                        <div className="flex items-center justify-between mt-3">
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30">
                                Đang mở
                            </span>
                            <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-rose-300 group-hover:translate-x-0.5 transition-all" />
                        </div>
                    </div>

                    {/* Card 2: Bầu Cua Tôm Cá */}
                    <div
                        onClick={() => onSelectGame('baucua')}
                        className="glass-card-interactive rounded-2xl p-4 border border-purple-500/30 hover:border-purple-400/60 relative overflow-hidden group cursor-pointer active:scale-95"
                    >
                        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-purple-600 to-pink-500 text-white flex items-center justify-center mb-3 shadow-glow-purple">
                            <Sparkles className="w-5 h-5" />
                        </div>
                        <h4 className="font-bold text-sm text-slate-100 group-hover:text-purple-300 transition-colors">
                            Bầu Cua Tôm Cá
                        </h4>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                            Lắc 6 linh vật, nhân thưởng lớn
                        </p>
                        <div className="flex items-center justify-between mt-3">
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30">
                                Đang mở
                            </span>
                            <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-purple-300 group-hover:translate-x-0.5 transition-all" />
                        </div>
                    </div>

                    {/* Card 3: Câu Cá Cyber */}
                    <div
                        onClick={() => onSelectGame('cauca')}
                        className="glass-card-interactive rounded-2xl p-4 border border-cyan-500/30 hover:border-cyan-400/70 relative overflow-hidden group cursor-pointer active:scale-95 shadow-md"
                    >
                        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-cyan-500 to-blue-600 text-white flex items-center justify-center mb-3 shadow-glow-cyan group-hover:scale-105 transition-transform">
                            <Fish className="w-5 h-5" />
                        </div>
                        <h4 className="font-bold text-sm text-slate-100 group-hover:text-cyan-300 transition-colors">
                            Câu Cá Cyber
                        </h4>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                            Săn cá hiếm, rương báu & giỏ cá
                        </p>
                        <div className="flex items-center justify-between mt-3">
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-400/40 font-bold">
                                Đang mở
                            </span>
                            <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-cyan-300 group-hover:translate-x-0.5 transition-all" />
                        </div>
                    </div>

                    {/* Card 4: Vòng Quay May Mắn */}
                    <div
                        onClick={() => onSelectGame('vongquay')}
                        className="glass-card-interactive rounded-2xl p-4 border border-white/10 relative overflow-hidden group cursor-pointer active:scale-95"
                    >
                        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-amber-500 to-rose-600 text-white flex items-center justify-center mb-3 shadow-glow-amber">
                            <Gift className="w-5 h-5" />
                        </div>
                        <h4 className="font-bold text-sm text-slate-100 group-hover:text-amber-300 transition-colors">
                            Vòng Quay VIP
                        </h4>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                            Quay số trúng vật phẩm & xu
                        </p>
                        <div className="flex items-center justify-between mt-3">
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                Sắp mở
                            </span>
                            <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-amber-300 group-hover:translate-x-0.5 transition-all" />
                        </div>
                    </div>
                </div>
            </div>

            {/* 5. Bottom Sheet Drawer: Trung Tâm Kiếm Tiền Tập Trung */}
            <EarnHubDrawer 
                isOpen={isEarnHubOpen} 
                onClose={() => setIsEarnHubOpen(false)}
                onRewardClaimed={() => {
                    refreshProfile();
                    loadOverview();
                }}
            />
        </div>
    );
}
