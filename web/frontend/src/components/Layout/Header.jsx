import React, { useState } from 'react';
import { useGame } from '../../context/GameContext';
import { useAuth } from '../../context/AuthContext';
import { 
    Coins, 
    Server, 
    RotateCcw, 
    LogOut, 
    ChevronDown, 
    Zap, 
    Crown,
    RotateCw,
    Shield
} from 'lucide-react';

export default function Header() {
    const { profile, loading, refreshProfile, switchServer } = useGame();
    const { logout } = useAuth();
    const [showMenu, setShowMenu] = useState(false);

    const credits = profile?.credits ?? 0;
    const serverName = profile?.server_name || 'Đang kết nối...';
    const hasVip = Boolean(profile?.has_vip);

    return (
        <header className="sticky top-0 z-40 w-full bg-[#0b0f19]/90 backdrop-blur-md border-b border-white/10 pt-[env(safe-area-inset-top,12px)]">
            <div className="max-w-[480px] mx-auto px-4 py-2.5 flex items-center justify-between">
                
                {/* Cụm trái: Server Info & Status */}
                <div 
                    onClick={() => setShowMenu(prev => !prev)}
                    className="flex items-center space-x-2 cursor-pointer group select-none overflow-hidden max-w-[55%]"
                >
                    <div className="relative w-8 h-8 rounded-xl bg-gradient-to-br from-purple-600 to-indigo-600 flex items-center justify-center text-white shadow-glow-purple flex-shrink-0">
                        <Server className="w-4 h-4 text-cyan-300" />
                        <div className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 bg-emerald-500 rounded-full border-2 border-[#0b0f19] animate-pulse" />
                    </div>

                    <div className="overflow-hidden">
                        <div className="flex items-center space-x-1">
                            <span className="text-xs font-bold text-slate-100 truncate group-hover:text-cyan-300 transition-colors">
                                {serverName}
                            </span>
                            <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform ${showMenu ? 'rotate-180 text-cyan-400' : ''}`} />
                        </div>
                        <div className="flex items-center space-x-1.5 text-[10px] text-slate-400">
                            <span className="text-emerald-400 font-mono font-medium">● Online</span>
                            <span>•</span>
                            <span className="truncate font-mono">Lv.{profile?.level || 1}</span>
                            {hasVip && (
                                <span className="inline-flex items-center px-1 rounded bg-amber-500/20 text-amber-300 text-[9px] font-bold">
                                    <Crown className="w-2.5 h-2.5 mr-0.5" /> VIP
                                </span>
                            )}
                        </div>
                    </div>
                </div>

                {/* Cụm phải: Số dư Xu phát sáng viền vàng Cyberpunk */}
                <div className="flex items-center space-x-2">
                    <button
                        onClick={refreshProfile}
                        disabled={loading}
                        title="Làm mới số dư"
                        className="p-1.5 rounded-xl text-slate-400 hover:text-cyan-300 hover:bg-white/5 active:scale-95 transition-all disabled:opacity-50"
                    >
                        <RotateCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-cyan-400' : ''}`} />
                    </button>

                    <div 
                        onClick={() => setShowMenu(prev => !prev)}
                        className="flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-amber-500/15 to-yellow-500/10 border border-amber-500/40 shadow-glow-amber cursor-pointer active:scale-95 transition-all"
                    >
                        <div className="w-5 h-5 rounded-full bg-amber-400/20 flex items-center justify-center flex-shrink-0">
                            <Coins className="w-3.5 h-3.5 text-amber-400" />
                        </div>
                        <span className="text-xs font-bold text-amber-300 font-mono tracking-wide">
                            {credits.toLocaleString('vi-VN')}
                        </span>
                        <span className="text-[10px] font-bold text-amber-400/70 uppercase">
                            Xu
                        </span>
                    </div>
                </div>
            </div>

            {/* Dropdown Menu Tiện Ích */}
            {showMenu && (
                <div className="max-w-[480px] mx-auto px-4 pb-3">
                    <div className="p-3 rounded-2xl glass-panel border border-white/15 shadow-2xl animate-in fade-in slide-in-from-top-2 duration-200">
                        <div className="flex items-center justify-between pb-2 mb-2 border-b border-white/10 text-xs">
                            <div className="flex items-center space-x-2">
                                <Shield className="w-4 h-4 text-purple-400" />
                                <span className="text-slate-200 font-semibold">{profile?.name || 'Chiến Binh'}</span>
                            </div>
                            <span className="text-[10px] font-mono text-cyan-400">UID: {profile?.psid}</span>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                            <button
                                onClick={() => {
                                    setShowMenu(false);
                                    switchServer();
                                }}
                                className="flex items-center justify-center space-x-2 py-2 px-3 rounded-xl bg-purple-500/15 border border-purple-500/30 text-purple-300 text-xs font-semibold hover:bg-purple-500/25 active:scale-95 transition-all"
                            >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>Đổi Server</span>
                            </button>

                            <button
                                onClick={() => {
                                    setShowMenu(false);
                                    logout();
                                }}
                                className="flex items-center justify-center space-x-2 py-2 px-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-semibold hover:bg-rose-500/25 active:scale-95 transition-all"
                            >
                                <LogOut className="w-3.5 h-3.5" />
                                <span>Đăng Xuất</span>
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </header>
    );
}
