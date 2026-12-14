import React, { useState, useRef, useEffect } from 'react';
import { 
    Send, 
    MessageSquare, 
    Crown, 
    Zap, 
    Shield,
    Sparkles,
    Flame
} from 'lucide-react';

const DEFAULT_QUICK_MSGS = [
    '🔥 Bắt Tài đi!',
    '🌊 Theo Xỉu!',
    '💥 Tất tay nào',
    '💎 Cầu đẹp quá',
    '🤖 Bot uy tín'
];

export default function LiveRoomChat({ messages = [], onSendMessage, currentPsid, quickMessages }) {
    const [text, setText] = useState('');
    const [sending, setSending] = useState(false);
    const scrollRef = useRef(null);

    // Tự động cuộn xuống tin nhắn mới nhất
    useEffect(() => {
        if (scrollRef.current) {
            scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        }
    }, [messages]);

    const handleSend = async (e) => {
        if (e) e.preventDefault();
        const clean = text.trim();
        if (!clean || sending) return;

        setSending(true);
        try {
            await onSendMessage(clean);
            setText('');
        } catch (_) {
        } finally {
            setSending(false);
        }
    };

    const QUICK_MSGS = Array.isArray(quickMessages) && quickMessages.length > 0 ? quickMessages : DEFAULT_QUICK_MSGS;

    return (
        <div className="glass-panel rounded-2xl border border-white/10 flex flex-col h-[280px] overflow-hidden shadow-2xl">
            {/* Header Khung Chat */}
            <div className="px-3 py-2 border-b border-white/10 bg-white/[0.02] flex items-center justify-between">
                <div className="flex items-center space-x-1.5 text-xs font-bold text-slate-200">
                    <MessageSquare className="w-3.5 h-3.5 text-cyan-400" />
                    <span className="font-orbitron tracking-wide">LIVE CHAT NHÓM</span>
                </div>
                <div className="flex items-center space-x-1 text-[10px] text-emerald-400 font-mono">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    <span>Real-time</span>
                </div>
            </div>

            {/* Danh Sách Tin Nhắn Scrollable */}
            <div 
                ref={scrollRef}
                className="flex-1 p-2.5 overflow-y-auto space-y-2 text-xs scrollbar-none"
            >
                {messages.length === 0 ? (
                    <div className="h-full flex items-center justify-center text-slate-400 italic text-[11px]">
                        Chưa có tin nhắn nào. Hãy gửi lời chào đầu tiên!
                    </div>
                ) : (
                    messages.map((msg, index) => {
                        // 1. Tin nhắn hệ thống (System log)
                        if (msg.isSystem) {
                            return (
                                <div 
                                    key={msg.id || index}
                                    className="p-1.5 rounded-xl bg-purple-950/40 border border-purple-500/20 text-[11px] text-purple-300 flex items-start space-x-1.5 animate-in fade-in duration-200"
                                >
                                    <Zap className="w-3.5 h-3.5 text-amber-400 flex-shrink-0 mt-0.5" />
                                    <span className="leading-snug">{msg.message}</span>
                                </div>
                            );
                        }

                        // 2. Tin nhắn của người dùng
                        const isMe = currentPsid && String(msg.psid) === String(currentPsid);

                        return (
                            <div 
                                key={msg.id || index}
                                className={`flex flex-col space-y-0.5 animate-in fade-in duration-200 ${
                                    isMe ? 'items-end' : 'items-start'
                                }`}
                            >
                                <div className="flex items-center space-x-1 text-[10px] text-slate-400 px-1">
                                    {msg.hasVip && (
                                        <span className="inline-flex items-center px-1 py-0.2 rounded bg-amber-500/20 text-amber-300 text-[8px] font-bold border border-amber-500/30">
                                            <Crown className="w-2.5 h-2.5 mr-0.5" /> VIP
                                        </span>
                                    )}
                                    <span className={`font-semibold ${isMe ? 'text-cyan-300' : 'text-slate-300'}`}>
                                        {msg.name || 'Chiến Binh'}
                                    </span>
                                </div>

                                <div className={`max-w-[82%] px-2.5 py-1.5 rounded-2xl break-words text-[11px] leading-relaxed shadow-sm ${
                                    isMe
                                        ? 'bg-gradient-to-r from-cyan-600/80 to-blue-600/80 text-white rounded-tr-none border border-cyan-400/40'
                                        : 'bg-slate-800/80 text-slate-100 rounded-tl-none border border-white/10'
                                }`}>
                                    {msg.message}
                                </div>
                            </div>
                        );
                    })
                )}
            </div>

            {/* Thanh Quick Emojis / Messages */}
            <div className="px-2 py-1 flex items-center space-x-1 overflow-x-auto scrollbar-none bg-black/20 border-t border-white/5">
                {QUICK_MSGS.map((quick, idx) => (
                    <button
                        key={idx}
                        onClick={() => setText(quick)}
                        className="flex-shrink-0 px-2 py-0.5 rounded-full bg-white/5 hover:bg-white/10 text-[10px] text-slate-300 border border-white/10 active:scale-95 transition-all"
                    >
                        {quick}
                    </button>
                ))}
            </div>

            {/* Input Gửi Tin Nhắn */}
            <form onSubmit={handleSend} className="p-2 bg-slate-950/60 border-t border-white/10 flex items-center space-x-1.5">
                <input
                    type="text"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    placeholder="Nhập tin nhắn..."
                    maxLength={150}
                    className="flex-1 bg-white/5 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-slate-100 placeholder-slate-400 focus:outline-none focus:border-cyan-400/60 transition-colors"
                />

                <button
                    type="submit"
                    disabled={!text.trim() || sending}
                    className="p-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold active:scale-95 transition-all disabled:opacity-40 disabled:pointer-events-none shadow-glow-cyan"
                >
                    <Send className="w-3.5 h-3.5" />
                </button>
            </form>
        </div>
    );
}
