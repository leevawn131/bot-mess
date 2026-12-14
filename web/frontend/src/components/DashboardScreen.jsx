import React, { useState } from 'react';
import Header from './Layout/Header';
import BottomNav from './Layout/BottomNav';
import TaiXiuMultiplayer from './Games/TaiXiuMultiplayer';
import BauCua from './Games/BauCua';
import FishingLake from './Fishing/FishingLake';
import ComingSoon from './Games/ComingSoon';
import Home from './Home/Home';
import { GameProvider, useGame } from '../context/GameContext';
import { useAuth } from '../context/AuthContext';
import { 
    Coins, 
    Zap, 
    Shield, 
    Crown, 
    Server, 
    RotateCcw, 
    LogOut, 
    Flame, 
    Dices, 
    Sparkles, 
    Fish, 
    ShoppingBag, 
    User, 
    RefreshCw,
    CheckCircle2,
    ChevronRight,
    TrendingUp
} from 'lucide-react';

function DashboardContent() {
    const { profile, loading, refreshProfile, switchServer } = useGame();
    const { logout } = useAuth();

    // 4 tab chính: 'home' | 'games' | 'shop' | 'profile'
    const [activeTab, setActiveTab] = useState('home');
    
    // Sub-tab trong mục Trò Chơi: 'taixiu' | 'baucua'
    const [selectedGame, setSelectedGame] = useState('taixiu');

    const credits = profile?.credits ?? 0;
    const isVIP = Boolean(profile?.has_vip);
    const energy = profile?.energy ?? 100;
    const maxEnergy = profile?.max_energy ?? 100;
    const energyPercent = Math.min(100, Math.max(0, Math.round((energy / maxEnergy) * 100)));

    return (
        <div className="relative z-10 flex flex-col min-h-screen max-w-[480px] mx-auto bg-[#0b0f19] text-slate-100 overflow-x-hidden">
            {/* 1. Top Header Cố Định */}
            <Header />

            {/* 2. Main Content View Area */}
            <main className="flex-1 px-4 pt-3 pb-24 overflow-y-auto">

                {/* TAB 1: SẢNH CHÍNH (HOME) */}
                {activeTab === 'home' && (
                    <Home 
                        onSelectGame={(gameKey) => {
                            if (gameKey === 'shop') {
                                setActiveTab('shop');
                            } else {
                                setSelectedGame(gameKey);
                                setActiveTab('games');
                            }
                        }}
                    />
                )}

                {/* TAB 2: TRÒ CHƠI (GAMES) */}
                {activeTab === 'games' && (
                    <div className="space-y-3 animate-in fade-in duration-300">
                        {/* Sub-tab chuyển đổi game nhanh: 3 trò chơi */}
                        <div className="grid grid-cols-3 p-1 rounded-2xl glass-panel border border-white/10 text-xs font-orbitron font-bold">
                            <button
                                onClick={() => setSelectedGame('taixiu')}
                                className={`py-2 rounded-xl transition-all flex items-center justify-center space-x-1 ${
                                    selectedGame === 'taixiu'
                                        ? 'bg-rose-600 text-white shadow-glow-rose'
                                        : 'text-slate-400 hover:text-slate-200'
                                }`}
                            >
                                <Dices className="w-3.5 h-3.5" />
                                <span className="text-[11px]">TÀI XỈU</span>
                            </button>

                            <button
                                onClick={() => setSelectedGame('baucua')}
                                className={`py-2 rounded-xl transition-all flex items-center justify-center space-x-1 ${
                                    selectedGame === 'baucua'
                                        ? 'bg-purple-600 text-white shadow-glow-purple'
                                        : 'text-slate-400 hover:text-slate-200'
                                }`}
                            >
                                <Sparkles className="w-3.5 h-3.5" />
                                <span className="text-[11px]">BẦU CUA</span>
                            </button>

                            <button
                                onClick={() => setSelectedGame('cauca')}
                                className={`py-2 rounded-xl transition-all flex items-center justify-center space-x-1 ${
                                    selectedGame === 'cauca' || selectedGame === 'fishing'
                                        ? 'bg-cyan-600 text-white shadow-glow-cyan'
                                        : 'text-slate-400 hover:text-slate-200'
                                }`}
                            >
                                <Fish className="w-3.5 h-3.5" />
                                <span className="text-[11px]">HỒ CÂU CÁ</span>
                            </button>
                        </div>

                        {/* Game Component tương ứng */}
                        {selectedGame === 'taixiu' && <TaiXiuMultiplayer />}
                        {selectedGame === 'baucua' && <BauCua />}
                        {(selectedGame === 'cauca' || selectedGame === 'fishing') && <FishingLake />}
                        {selectedGame === 'vongquay' && (
                            <ComingSoon
                                title="Vòng Quay Nhân Phẩm (Gacha)"
                                description="Tính năng Vòng Quay Gacha đang được hoàn thiện và sẽ sớm ra mắt!"
                            />
                        )}
                    </div>
                )}

                {/* TAB 3: CỬA HÀNG (SHOP) */}
                {activeTab === 'shop' && (
                    <div className="space-y-4 animate-in fade-in duration-300">
                        <div className="flex items-center justify-between px-1">
                            <h3 className="font-orbitron text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center space-x-1.5">
                                <ShoppingBag className="w-4 h-4 text-emerald-400" />
                                <span>CỬA HÀNG VẬT PHẨM</span>
                            </h3>
                            <span className="text-[10px] font-mono text-emerald-400">
                                SHOP & GACHA
                            </span>
                        </div>

                        {/* Danh sách vật phẩm mẫu */}
                        <div className="grid grid-cols-2 gap-3">
                            <div className="glass-panel rounded-2xl p-4 border border-white/10 flex flex-col justify-between">
                                <div>
                                    <div className="text-3xl mb-2">🎣</div>
                                    <h4 className="font-bold text-xs text-slate-100">Cần Câu Titan</h4>
                                    <p className="text-[10px] text-slate-400 mt-0.5">Tăng 15% tỉ lệ câu cá quý hiếm</p>
                                </div>
                                <button className="mt-3 w-full py-1.5 rounded-xl bg-white/5 border border-white/10 text-[11px] font-mono text-slate-400 cursor-not-allowed">
                                    Sắp mở bán
                                </button>
                            </div>

                            <div className="glass-panel rounded-2xl p-4 border border-white/10 flex flex-col justify-between">
                                <div>
                                    <div className="text-3xl mb-2">🦐</div>
                                    <h4 className="font-bold text-xs text-slate-100">Mồi Tôm Huỳnh Đế</h4>
                                    <p className="text-[10px] text-slate-400 mt-0.5">Mồi đặc biệt thu hút cá King</p>
                                </div>
                                <button className="mt-3 w-full py-1.5 rounded-xl bg-white/5 border border-white/10 text-[11px] font-mono text-slate-400 cursor-not-allowed">
                                    Sắp mở bán
                                </button>
                            </div>

                            <div className="glass-panel rounded-2xl p-4 border border-white/10 flex flex-col justify-between">
                                <div>
                                    <div className="text-3xl mb-2">👑</div>
                                    <h4 className="font-bold text-xs text-slate-100">Thẻ VIP 7 Ngày</h4>
                                    <p className="text-[10px] text-slate-400 mt-0.5">+50 Thể lực, hồi 1.5x, hoàn 5% cược</p>
                                </div>
                                <button className="mt-3 w-full py-1.5 rounded-xl bg-white/5 border border-white/10 text-[11px] font-mono text-slate-400 cursor-not-allowed">
                                    Sắp mở bán
                                </button>
                            </div>

                            <div className="glass-panel rounded-2xl p-4 border border-white/10 flex flex-col justify-between">
                                <div>
                                    <div className="text-3xl mb-2">🍀</div>
                                    <h4 className="font-bold text-xs text-slate-100">Bùa May Mắn</h4>
                                    <p className="text-[10px] text-slate-400 mt-0.5">+5% may mắn trong Minigame</p>
                                </div>
                                <button className="mt-3 w-full py-1.5 rounded-xl bg-white/5 border border-white/10 text-[11px] font-mono text-slate-400 cursor-not-allowed">
                                    Sắp mở bán
                                </button>
                            </div>
                        </div>

                        <ComingSoon 
                            title="Hệ Thống Mua Sắm & Giao Dịch" 
                            description="Tính năng mua cần câu, mồi câu và bán cá đổi xu sẽ ra mắt đồng bộ với minigame Câu Cá!" 
                        />
                    </div>
                )}

                {/* TAB 4: HỒ SƠ (PROFILE) */}
                {activeTab === 'profile' && (
                    <div className="space-y-4 animate-in fade-in duration-300">
                        <div className="glass-panel rounded-3xl p-5 border border-white/10 shadow-2xl space-y-4">
                            {/* Avatar & Header Profile */}
                            <div className="flex items-center space-x-3 pb-3 border-b border-white/10">
                                <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-cyan-500 to-blue-600 flex items-center justify-center text-white font-orbitron font-extrabold text-xl shadow-glow-cyan">
                                    {profile?.name?.charAt(0)?.toUpperCase() || 'U'}
                                </div>
                                <div>
                                    <div className="flex items-center space-x-1.5">
                                        <h3 className="font-bold text-base text-slate-100">
                                            {profile?.name || 'Chiến Binh'}
                                        </h3>
                                        {isVIP && (
                                            <span className="px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold border border-amber-500/30">
                                                VIP
                                            </span>
                                        )}
                                    </div>
                                    <span className="text-xs text-slate-400 font-mono">
                                        UID: {profile?.psid}
                                    </span>
                                </div>
                            </div>

                            {/* Thông tin chi tiết */}
                            <div className="space-y-2 text-xs font-mono">
                                <div className="flex items-center justify-between p-2.5 rounded-xl bg-white/[0.03] border border-white/5">
                                    <span className="text-slate-400">Máy chủ hiện tại:</span>
                                    <span className="text-cyan-300 font-bold">{profile?.server_name}</span>
                                </div>
                                <div className="flex items-center justify-between p-2.5 rounded-xl bg-white/[0.03] border border-white/5">
                                    <span className="text-slate-400">Số dư khả dụng:</span>
                                    <span className="text-amber-300 font-bold">{credits.toLocaleString('vi-VN')} Xu</span>
                                </div>
                                <div className="flex items-center justify-between p-2.5 rounded-xl bg-white/[0.03] border border-white/5">
                                    <span className="text-slate-400">Cấp độ nhân vật:</span>
                                    <span className="text-slate-200 font-bold">Cấp {profile?.level || 1}</span>
                                </div>
                                <div className="flex items-center justify-between p-2.5 rounded-xl bg-white/[0.03] border border-white/5">
                                    <span className="text-slate-400">Thể lực:</span>
                                    <span className="text-emerald-400 font-bold">{energy}/{maxEnergy}</span>
                                </div>
                                <div className="flex items-center justify-between p-2.5 rounded-xl bg-white/[0.03] border border-white/5">
                                    <span className="text-slate-400">Đặc quyền VIP:</span>
                                    <span className={isVIP ? 'text-amber-400 font-bold' : 'text-slate-400'}>
                                        {isVIP ? 'Đang kích hoạt' : 'Chưa đăng ký'}
                                    </span>
                                </div>
                            </div>

                            {/* Các nút hành động */}
                            <div className="pt-2 space-y-2">
                                <button
                                    onClick={switchServer}
                                    className="w-full py-3 rounded-2xl bg-purple-500/15 border border-purple-500/30 text-purple-300 text-xs font-orbitron font-bold flex items-center justify-center space-x-2 active:scale-98 transition-all hover:bg-purple-500/25"
                                >
                                    <RotateCcw className="w-4 h-4" />
                                    <span>ĐỔI MÁY CHỦ KHÁC</span>
                                </button>

                                <button
                                    onClick={logout}
                                    className="w-full py-3 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-orbitron font-bold flex items-center justify-center space-x-2 active:scale-98 transition-all hover:bg-rose-500/25"
                                >
                                    <LogOut className="w-4 h-4" />
                                    <span>ĐĂNG XUẤT TÀI KHOẢN</span>
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </main>

            {/* 3. Floating Bottom Navigation Bar Chuẩn Theo Ảnh */}
            <BottomNav activeTab={activeTab} onTabChange={setActiveTab} />
        </div>
    );
}

export default function DashboardScreen() {
    return (
        <GameProvider>
            <DashboardContent />
        </GameProvider>
    );
}
