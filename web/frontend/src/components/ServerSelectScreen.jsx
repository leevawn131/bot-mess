import React, { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { 
    Server, 
    Coins, 
    Shield, 
    LogOut, 
    RotateCw, 
    ChevronRight, 
    Sparkles, 
    Users, 
    Globe, 
    Zap, 
    CheckCircle2,
    AlertCircle
} from 'lucide-react';

export default function ServerSelectScreen() {
    const { user, servers, fetchServers, selectServer, logout, isLoading, error } = useAuth();
    const [selectedThreadId, setSelectedThreadId] = useState(null);
    const [connectingId, setConnectingId] = useState(null);

    useEffect(() => {
        fetchServers();
    }, []);

    const handleSelect = async (thread_id) => {
        setConnectingId(thread_id);
        const res = await selectServer(thread_id);
        if (!res.success) {
            setConnectingId(null);
        }
    };

    return (
        <div className="relative z-10 flex flex-col justify-between min-h-screen px-4 pt-safe pb-safe max-w-[480px] mx-auto">
            {/* Top Bar: User Profile & Actions */}
            <div className="pt-4 pb-3">
                <div className="flex items-center justify-between p-3 rounded-2xl glass-panel border border-white/10">
                    <div className="flex items-center space-x-3 overflow-hidden">
                        <div className="relative flex items-center justify-center w-10 h-10 rounded-xl bg-gradient-to-br from-purple-600 to-cyan-500 shadow-glow-purple flex-shrink-0">
                            <span className="font-orbitron font-bold text-sm text-white">
                                {user?.name?.charAt(0)?.toUpperCase() || 'U'}
                            </span>
                            <div className="absolute -bottom-0.5 -right-0.5 w-3 h-3 bg-emerald-500 rounded-full border-2 border-[#0b0f19]" />
                        </div>
                        <div className="overflow-hidden">
                            <h3 className="text-xs font-semibold text-slate-100 truncate">
                                {user?.name || 'Chiến Binh'}
                            </h3>
                            <p className="text-[10px] text-cyan-400 font-mono truncate">
                                UID: {user?.psid}
                            </p>
                        </div>
                    </div>

                    <div className="flex items-center space-x-1.5 flex-shrink-0">
                        <button
                            onClick={fetchServers}
                            disabled={isLoading}
                            title="Làm mới danh sách"
                            className="p-2 rounded-xl text-slate-400 hover:text-cyan-300 hover:bg-white/5 transition-all active:scale-95 disabled:opacity-50"
                        >
                            <RotateCw className={`w-4 h-4 ${isLoading ? 'animate-spin text-cyan-400' : ''}`} />
                        </button>
                        <button
                            onClick={logout}
                            title="Đăng xuất"
                            className="p-2 rounded-xl text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 transition-all active:scale-95"
                        >
                            <LogOut className="w-4 h-4" />
                        </button>
                    </div>
                </div>
            </div>

            {/* Server Selection Title */}
            <div className="py-2 text-center">
                <div className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-purple-500/15 border border-purple-500/30 text-purple-300 text-[11px] font-orbitron font-medium mb-1.5">
                    <Server className="w-3.5 h-3.5 text-cyan-400" />
                    <span>LỰA CHỌN MÁY CHỦ</span>
                </div>
                <h2 className="text-lg font-orbitron font-bold text-slate-100">
                    CHỌN THẾ GIỚI KẾT NỐI
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                    Tài sản & Số dư được cách ly riêng biệt theo từng Box Chat
                </p>
            </div>

            {/* Error Display */}
            {error && (
                <div className="flex items-start p-3 my-2 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-xs shadow-glow-rose">
                    <AlertCircle className="w-4 h-4 text-rose-400 mr-2 flex-shrink-0 mt-0.5" />
                    <span>{error}</span>
                </div>
            )}

            {/* Servers List Container */}
            <div className="flex-1 my-2 overflow-y-auto space-y-3 pr-0.5 max-h-[58vh]">
                {isLoading && servers.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-16 text-slate-400">
                        <RotateCw className="w-8 h-8 text-purple-400 animate-spin mb-3" />
                        <p className="text-xs font-mono">ĐANG QUÉT MÁY CHỦ...</p>
                    </div>
                ) : servers.length === 0 ? (
                    /* Empty State */
                    <div className="glass-panel rounded-2xl p-6 text-center border border-dashed border-white/15">
                        <div className="w-12 h-12 rounded-full bg-purple-500/20 text-purple-300 flex items-center justify-center mx-auto mb-3">
                            <Users className="w-6 h-6" />
                        </div>
                        <h4 className="text-sm font-semibold text-slate-200">Chưa có nhóm nào khả dụng</h4>
                        <p className="text-xs text-slate-400 mt-1 mb-4 leading-relaxed">
                            Chỉ những nhóm chat đang thuê gói Adminbot và có Bot hoạt động mới được hiển thị tại đây. Hãy thêm Bot vào nhóm và kích hoạt gói để bắt đầu!
                        </p>
                        <button
                            onClick={fetchServers}
                            className="neon-btn-purple py-2.5 px-5 rounded-xl text-white font-orbitron text-xs font-bold uppercase tracking-wider flex items-center justify-center space-x-2 mx-auto"
                        >
                            <RotateCw className="w-3.5 h-3.5" />
                            <span>LÀM MỚI DANH SÁCH</span>
                        </button>
                    </div>
                ) : (
                    servers.map((srv) => {
                        const isConnecting = connectingId === srv.thread_id;

                        return (
                            <div
                                key={srv.thread_id}
                                onClick={() => !connectingId && handleSelect(srv.thread_id)}
                                className={`glass-card-interactive rounded-2xl p-4 cursor-pointer relative overflow-hidden group ${
                                    isConnecting ? 'border-cyan-400 shadow-glow-cyan bg-cyan-950/30' : ''
                                }`}
                            >
                                {/* Background Accent Glow */}
                                <div className="absolute top-0 right-0 -mr-10 -mt-10 w-24 h-24 rounded-full bg-purple-500/10 blur-xl group-hover:bg-cyan-500/20 transition-all pointer-events-none" />

                                <div className="flex items-center justify-between">
                                    <div className="flex items-center space-x-3 overflow-hidden">
                                        <div className="w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 bg-gradient-to-br from-purple-600 to-indigo-600 text-white shadow-glow-purple">
                                            <Users className="w-5 h-5" />
                                        </div>

                                        <div className="overflow-hidden">
                                            <div className="flex items-center space-x-2">
                                                <h3 className="font-semibold text-sm text-slate-100 truncate group-hover:text-cyan-300 transition-colors">
                                                    {srv.server_name}
                                                </h3>
                                            </div>
                                            
                                            <div className="flex items-center space-x-3 mt-1 text-xs">
                                                <span className="flex items-center text-amber-400 font-mono font-medium">
                                                    <Coins className="w-3.5 h-3.5 mr-1 text-amber-400" />
                                                    {srv.credits.toLocaleString('vi-VN')} Xu
                                                </span>
                                                <span className="text-slate-400 font-mono text-[11px]">
                                                    Lv.{srv.level}
                                                </span>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Action Icon / Status */}
                                    <div className="pl-2 flex-shrink-0">
                                        {isConnecting ? (
                                            <div className="flex items-center space-x-1 text-cyan-300 font-mono text-xs">
                                                <RotateCw className="w-4 h-4 animate-spin text-cyan-400" />
                                            </div>
                                        ) : (
                                            <div className="w-8 h-8 rounded-full bg-white/5 flex items-center justify-center text-slate-400 group-hover:bg-cyan-500/20 group-hover:text-cyan-300 transition-all">
                                                <ChevronRight className="w-4 h-4" />
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        );
                    })
                )}
            </div>

            {/* Bottom Info Note */}
            <div className="pt-2 pb-4 text-center">
                <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/5 text-[11px] text-slate-400 flex items-center justify-center space-x-2">
                    <Zap className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" />
                    <span>Mẹo: Bạn có thể chuyển đổi server bất cứ lúc nào trong game.</span>
                </div>
            </div>
        </div>
    );
}
