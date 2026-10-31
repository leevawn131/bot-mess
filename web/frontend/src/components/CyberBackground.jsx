import React from 'react';

export default function CyberBackground() {
    return (
        <div className="fixed inset-0 pointer-events-none overflow-hidden z-0 bg-[#0b0f19]">
            {/* Lớp lưới không gian Cyberpunk */}
            <div 
                className="absolute inset-0 opacity-[0.06]"
                style={{
                    backgroundImage: `
                        linear-gradient(to right, rgba(139, 92, 246, 0.4) 1px, transparent 1px),
                        linear-gradient(to bottom, rgba(6, 182, 212, 0.4) 1px, transparent 1px)
                    `,
                    backgroundSize: '36px 36px'
                }}
            />

            {/* Quầng sáng Neon Tím (Đỉnh) */}
            <div 
                className="absolute -top-[15%] left-1/2 -translate-x-1/2 w-[340px] h-[340px] rounded-full blur-[100px] opacity-25 bg-gradient-to-br from-purple-600 to-indigo-600"
                style={{ transform: 'translate3d(-50%, 0, 0)' }}
            />

            {/* Quầng sáng Neon Cyan (Đáy) */}
            <div 
                className="absolute -bottom-[15%] left-1/2 -translate-x-1/2 w-[340px] h-[340px] rounded-full blur-[110px] opacity-20 bg-gradient-to-tr from-cyan-600 to-teal-500"
                style={{ transform: 'translate3d(-50%, 0, 0)' }}
            />

            {/* Điểm nhấn Amber vàng nhẹ ở góc */}
            <div 
                className="absolute top-1/3 -right-20 w-[180px] h-[180px] rounded-full blur-[90px] opacity-15 bg-amber-500"
            />
        </div>
    );
}
