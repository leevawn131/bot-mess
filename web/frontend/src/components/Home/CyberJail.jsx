import React, { useState, useEffect } from 'react';
import { 
    Lock, 
    AlertOctagon, 
    Clock, 
    ShieldAlert, 
    Radio, 
    RefreshCw,
    X
} from 'lucide-react';

export default function CyberJail({ 
    jailUntil, 
    remainingSeconds: initialSeconds = 0, 
    reason = 'Phạm tội trọng án', 
    onRefresh,
    onClose 
}) {
    const [secondsLeft, setSecondsLeft] = useState(initialSeconds);

    useEffect(() => {
        setSecondsLeft(initialSeconds);
    }, [initialSeconds]);

    // Bộ đếm ngược thời gian án phạt mỗi giây
    useEffect(() => {
        if (secondsLeft <= 0) return;

        const timer = setInterval(() => {
            setSecondsLeft(prev => {
                if (prev <= 1) {
                    clearInterval(timer);
                    if (onRefresh) onRefresh();
                    return 0;
                }
                return prev - 1;
            });
        }, 1000);

        return () => clearInterval(timer);
    }, [secondsLeft, onRefresh]);

    // Định dạng HH:MM:SS
    const formatTime = (totalSec) => {
        const hrs = Math.floor(totalSec / 3600);
        const mins = Math.floor((totalSec % 3600) / 60);
        const secs = totalSec % 60;
        return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    };

    return (
        <div className="relative w-full rounded-3xl overflow-hidden border border-rose-600/60 bg-gradient-to-b from-[#18080c] via-[#0d0711] to-[#080d19] p-5 shadow-[0_0_35px_rgba(225,29,72,0.4)] select-none text-center animate-in zoom-in-95 duration-200">
            
            {/* Đèn báo động khẩn cấp nhấp nháy đỏ */}
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-rose-600 via-red-500 to-rose-600 animate-pulse shadow-[0_0_15px_rgba(244,63,94,1)]" />

            {/* Header Trạng Thái Nhà Tù */}
            <div className="flex items-center justify-between pb-3 border-b border-rose-500/20 mb-3">
                <div className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-rose-950/80 border border-rose-500/50 text-rose-300 text-[10px] font-mono font-bold tracking-widest uppercase shadow-md">
                    <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping" />
                    <span>CYBER LOCKDOWN // PHÒNG GIAM TRỌNG ÁN</span>
                </div>

                {onClose && (
                    <button
                        onClick={onClose}
                        className="p-1 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition-all active:scale-95"
                    >
                        <X className="w-4 h-4" />
                    </button>
                )}
            </div>

            {/* Buồng Giam Hologram / Hoạt ảnh Song Sắt Điện Tử */}
            <div className="relative w-full h-44 rounded-2xl overflow-hidden border border-rose-500/40 my-2 shadow-inner group">
                <img 
                    src="/assets/robbery/cyber_jail.gif" 
                    alt="Cyber Jail"
                    onError={(e) => {
                        e.target.onerror = null;
                        e.target.src = 'https://i.giphy.com/media/3AjhA8idr4JNKqtApk/giphy.gif';
                    }}
                    className="w-full h-full object-cover object-center filter saturate-150 contrast-125"
                />

                {/* Song sắt laser điện tử đè lên trên */}
                <div className="absolute inset-0 bg-repeating-linear-stripes pointer-events-none opacity-40 z-10" 
                     style={{
                         backgroundImage: 'repeating-linear-gradient(90deg, transparent, transparent 18px, rgba(244,63,94,0.6) 18px, rgba(244,63,94,0.6) 20px)'
                     }}
                />

                {/* CRT Scanline và bóng tối viền vignette */}
                <div className="absolute inset-0 crt-overlay pointer-events-none z-10" />
                <div className="absolute inset-0 cinematic-vignette pointer-events-none z-10" />

                {/* Camera an ninh giám sát HUD */}
                <div className="absolute top-2 left-2 z-20 flex items-center space-x-1 px-2 py-0.5 rounded bg-black/80 border border-rose-500/40 text-[9px] font-mono text-rose-300">
                    <Radio className="w-2.5 h-2.5 text-rose-500 animate-pulse" />
                    <span>PRISON_CAM_07 • RESTRICTED</span>
                </div>

                <div className="absolute bottom-2 right-2 z-20 px-2 py-0.5 rounded bg-black/80 border border-white/10 text-[9px] font-mono text-slate-300">
                    KHU BIỆT GIAM
                </div>
            </div>

            {/* Đồng Hồ LED Đếm Ngược Án Phạt */}
            <div className="my-3 py-2 px-4 rounded-2xl bg-black/80 border border-rose-500/40 inline-block shadow-[0_0_15px_rgba(244,63,94,0.25)]">
                <div className="text-[10px] font-mono text-rose-300 tracking-wider flex items-center justify-center space-x-1 uppercase mb-0.5">
                    <Clock className="w-3 h-3 text-rose-400 animate-spin" style={{ animationDuration: '4s' }} />
                    <span>Thời Hạn Thụ Án Còn Lại</span>
                </div>
                <div className="font-orbitron font-black text-3xl text-rose-400 tracking-wider drop-shadow-[0_0_12px_rgba(244,63,94,0.8)]">
                    {formatTime(secondsLeft)}
                </div>
            </div>

            {/* Thông Tin Tội Danh */}
            <div className="space-y-1 my-2">
                <div className="inline-flex items-center space-x-1 text-xs font-bold text-slate-200">
                    <AlertOctagon className="w-4 h-4 text-rose-500" />
                    <span>TỘI DANH:</span>
                    <span className="text-rose-400 uppercase font-mono">{reason}</span>
                </div>
                <p className="text-[11px] text-slate-400 max-w-xs mx-auto leading-relaxed">
                    Bạn đã bị lực lượng an ninh bắt giữ. Mọi hành vi đột kích ngân hàng, cướp bóc và các đặc quyền kinh tế đều bị phong tỏa cho đến khi mãn hạn tù!
                </p>
            </div>

            {/* Nút Kiểm Tra Lại / Đóng */}
            <div className="pt-3 flex items-center justify-center space-x-2">
                <button
                    onClick={onRefresh}
                    className="flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-slate-900 border border-white/15 hover:border-white/30 text-slate-300 text-xs font-mono active:scale-95 transition-all shadow"
                >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Kiểm Tra Lại Án Phạt</span>
                </button>
            </div>
        </div>
    );
}
