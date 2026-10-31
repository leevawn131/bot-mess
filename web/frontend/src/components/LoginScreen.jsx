import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { Shield, Lock, User, Eye, EyeOff, Sparkles, AlertCircle, Bot, ArrowRight } from 'lucide-react';

export default function LoginScreen() {
    const { login, isLoading, error, setError } = useAuth();
    const [uid, setUid] = useState(() => localStorage.getItem('darkwin_user_psid') || '');
    const [password, setPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError(null);

        const cleanUid = uid.trim();
        const cleanPassword = password.trim();

        if (!cleanUid) {
            setError('Vui lòng nhập UID Facebook (PSID)!');
            return;
        }

        if (!cleanPassword) {
            setError('Vui lòng nhập Mật khẩu tài khoản!');
            return;
        }

        await login(cleanUid, cleanPassword);
    };

    return (
        <div className="relative z-10 flex flex-col justify-between min-h-screen px-4 pt-safe pb-safe max-w-[480px] mx-auto">
            {/* Header: Logo & Branding */}
            <div className="pt-6 pb-4 text-center">
                <div className="inline-flex items-center justify-center p-3 mb-3 rounded-2xl glass-panel neon-border-pulse">
                    <div className="relative flex items-center justify-center w-12 h-12 rounded-xl bg-gradient-to-br from-purple-600 via-indigo-600 to-cyan-500 shadow-glow-purple">
                        <Sparkles className="w-7 h-7 text-white animate-pulse" />
                    </div>
                </div>
                <h1 className="font-orbitron font-extrabold text-2xl tracking-wider uppercase bg-gradient-to-r from-purple-400 via-cyan-300 to-amber-300 bg-clip-text text-transparent">
                    DARKWIN ARENA
                </h1>
                <p className="mt-1 text-xs text-slate-400 font-medium tracking-wide">
                    CỔNG GAME MESSENGER BOT THẾ HỆ MỚI
                </p>
            </div>

            {/* Login Form Container */}
            <div className="glass-panel rounded-3xl p-6 my-auto shadow-2xl border border-white/10">
                <div className="flex items-center justify-between pb-4 mb-5 border-b border-white/10">
                    <div className="flex items-center space-x-2">
                        <Shield className="w-5 h-5 text-cyan-400" />
                        <span className="font-orbitron text-sm font-semibold text-slate-200 uppercase tracking-wider">
                            Xác Thực Danh Tính
                        </span>
                    </div>
                    <span className="text-[11px] px-2.5 py-0.5 rounded-full font-mono bg-purple-500/20 text-purple-300 border border-purple-500/30">
                        V2.4 ONLINE
                    </span>
                </div>

                {/* Alert Error Box */}
                {error && (
                    <div className="flex items-start p-3.5 mb-5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-xs shadow-glow-rose animate-fadeIn">
                        <AlertCircle className="w-4 h-4 text-rose-400 mr-2.5 flex-shrink-0 mt-0.5" />
                        <div className="flex-1 leading-relaxed whitespace-pre-line font-normal">
                            {error}
                        </div>
                    </div>
                )}

                <form onSubmit={handleSubmit} className="space-y-4">
                    {/* UID Facebook / PSID Field */}
                    <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1.5 ml-1">
                            UID Facebook / PSID
                        </label>
                        <div className="relative">
                            <div className="absolute inset-y-0 left-0 flex items-center pl-3.5 pointer-events-none text-slate-400">
                                <User className="w-4 h-4" />
                            </div>
                            <input
                                type="text"
                                inputMode="numeric"
                                value={uid}
                                onChange={(e) => setUid(e.target.value)}
                                placeholder="Ví dụ: 100075536463718"
                                className="glass-input w-full pl-10 pr-3.5 py-3 rounded-xl text-sm placeholder-slate-500"
                                disabled={isLoading}
                                autoCapitalize="none"
                                autoComplete="username"
                            />
                        </div>
                        <p className="mt-1 text-[11px] text-slate-400 ml-1">
                            💡 Dùng lệnh <code className="text-cyan-300 bg-cyan-950/60 px-1 py-0.5 rounded">!dangky</code> trong inbox bot để xem UID.
                        </p>
                    </div>

                    {/* Password Field */}
                    <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1.5 ml-1">
                            Mật Khẩu Web Game
                        </label>
                        <div className="relative">
                            <div className="absolute inset-y-0 left-0 flex items-center pl-3.5 pointer-events-none text-slate-400">
                                <Lock className="w-4 h-4" />
                            </div>
                            <input
                                type={showPassword ? 'text' : 'password'}
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                placeholder="Nhập mật khẩu của bạn..."
                                className="glass-input w-full pl-10 pr-11 py-3 rounded-xl text-sm placeholder-slate-500"
                                disabled={isLoading}
                                autoComplete="current-password"
                            />
                            <button
                                type="button"
                                onClick={() => setShowPassword(!showPassword)}
                                className="absolute inset-y-0 right-0 flex items-center pr-3.5 text-slate-400 hover:text-cyan-300 transition-colors"
                            >
                                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                            </button>
                        </div>
                    </div>

                    {/* Submit Button */}
                    <button
                        type="submit"
                        disabled={isLoading}
                        className="neon-btn-purple w-full py-3.5 px-4 rounded-xl text-white font-orbitron font-bold text-sm tracking-wider uppercase flex items-center justify-center space-x-2 mt-6 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                    >
                        {isLoading ? (
                            <>
                                <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
                                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                </svg>
                                <span>ĐANG KẾT NỐI...</span>
                            </>
                        ) : (
                            <>
                                <span>ĐĂNG NHẬP VÀO GAME</span>
                                <ArrowRight className="w-4 h-4 text-cyan-300" />
                            </>
                        )}
                    </button>
                </form>
            </div>

            {/* Instruction Guide Card */}
            <div className="glass-panel rounded-2xl p-4 my-4 border border-purple-500/20 bg-gradient-to-r from-purple-950/20 to-cyan-950/20">
                <div className="flex items-start space-x-3">
                    <div className="p-2 rounded-xl bg-purple-500/20 text-purple-300 flex-shrink-0 mt-0.5">
                        <Bot className="w-5 h-5" />
                    </div>
                    <div className="text-xs">
                        <h4 className="font-semibold text-slate-200">Chưa có tài khoản hoặc quên mật khẩu?</h4>
                        <p className="mt-1 text-slate-400 leading-relaxed">
                            Mở tin nhắn riêng (inbox 1-1) với Bot Messenger và gửi:
                        </p>
                        <div className="mt-1.5 font-mono text-[11px] text-cyan-300 bg-slate-900/80 px-2.5 py-1.5 rounded-lg border border-white/5 inline-block">
                            !dangky &lt;mật_khẩu_mới&gt;
                        </div>
                    </div>
                </div>
            </div>

            {/* Footer */}
            <div className="pb-4 text-center">
                <p className="text-[10px] text-slate-500 font-mono">
                    SECURED BY DARKWIN BOT ENGINE • WAL ISOLATION
                </p>
            </div>
        </div>
    );
}
