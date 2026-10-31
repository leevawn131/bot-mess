import React from 'react';
import { Sparkles, Clock, Hammer, Shield } from 'lucide-react';

export default function ComingSoon({ title = 'Tính Năng Đang Phát Triển', description = 'Hệ thống đang được hoàn thiện và sẽ ra mắt trong bản cập nhật tiếp theo!' }) {
    return (
        <div className="flex flex-col items-center justify-center py-16 px-4 text-center glass-panel rounded-3xl border border-white/10 shadow-2xl animate-in fade-in duration-300 my-4">
            <div className="w-16 h-16 rounded-3xl bg-gradient-to-br from-purple-600/30 to-cyan-500/20 border border-purple-400/40 flex items-center justify-center text-cyan-300 shadow-glow-purple mb-4">
                <Hammer className="w-8 h-8 animate-bounce" />
            </div>

            <div className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-cyan-500/10 border border-cyan-500/30 text-cyan-300 text-[11px] font-orbitron font-semibold mb-2">
                <Sparkles className="w-3.5 h-3.5" />
                <span>COMING SOON</span>
            </div>

            <h3 className="text-base font-orbitron font-bold text-slate-100 mb-1">
                {title}
            </h3>

            <p className="text-xs text-slate-400 max-w-xs leading-relaxed">
                {description}
            </p>
        </div>
    );
}
