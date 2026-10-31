import React from 'react';

/**
 * Component hiển thị 1 viên xí ngầu 3D chuẩn Casino với các chấm CSS sắc nét
 */
export default function Dice({ value = 1, size = 'md', isRolling = false }) {
    const safeVal = Math.min(6, Math.max(1, Number(value) || 1));

    // Size dimensions
    const sizeClasses = {
        sm: 'w-10 h-10 rounded-xl p-1.5',
        md: 'w-14 h-14 rounded-2xl p-2',
        lg: 'w-16 h-16 rounded-2xl p-2.5'
    }[size] || 'w-14 h-14 rounded-2xl p-2';

    const dotSize = {
        sm: 'w-2 h-2',
        md: 'w-2.5 h-2.5',
        lg: 'w-3 h-3'
    }[size] || 'w-2.5 h-2.5';

    // Dot layout configuration for 1-6
    const renderDots = () => {
        const isOneOrFour = safeVal === 1 || safeVal === 4;
        const dotColor = (safeVal === 1) ? 'bg-rose-500 shadow-glow-rose' : 'bg-slate-900';

        switch (safeVal) {
            case 1:
                return (
                    <div className="flex items-center justify-center w-full h-full">
                        <div className={`w-4 h-4 rounded-full bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.8)]`} />
                    </div>
                );
            case 2:
                return (
                    <div className="flex flex-col justify-between w-full h-full">
                        <div className="flex justify-start"><div className={`${dotSize} rounded-full ${dotColor}`} /></div>
                        <div className="flex justify-end"><div className={`${dotSize} rounded-full ${dotColor}`} /></div>
                    </div>
                );
            case 3:
                return (
                    <div className="flex flex-col justify-between w-full h-full">
                        <div className="flex justify-start"><div className={`${dotSize} rounded-full ${dotColor}`} /></div>
                        <div className="flex justify-center"><div className={`${dotSize} rounded-full ${dotColor}`} /></div>
                        <div className="flex justify-end"><div className={`${dotSize} rounded-full ${dotColor}`} /></div>
                    </div>
                );
            case 4:
                return (
                    <div className="flex flex-col justify-between w-full h-full">
                        <div className="flex justify-between">
                            <div className={`${dotSize} rounded-full bg-rose-500 shadow-sm`} />
                            <div className={`${dotSize} rounded-full bg-rose-500 shadow-sm`} />
                        </div>
                        <div className="flex justify-between">
                            <div className={`${dotSize} rounded-full bg-rose-500 shadow-sm`} />
                            <div className={`${dotSize} rounded-full bg-rose-500 shadow-sm`} />
                        </div>
                    </div>
                );
            case 5:
                return (
                    <div className="flex flex-col justify-between w-full h-full">
                        <div className="flex justify-between">
                            <div className={`${dotSize} rounded-full ${dotColor}`} />
                            <div className={`${dotSize} rounded-full ${dotColor}`} />
                        </div>
                        <div className="flex justify-center">
                            <div className={`${dotSize} rounded-full ${dotColor}`} />
                        </div>
                        <div className="flex justify-between">
                            <div className={`${dotSize} rounded-full ${dotColor}`} />
                            <div className={`${dotSize} rounded-full ${dotColor}`} />
                        </div>
                    </div>
                );
            case 6:
                return (
                    <div className="flex justify-between w-full h-full">
                        <div className="flex flex-col justify-between">
                            <div className={`${dotSize} rounded-full ${dotColor}`} />
                            <div className={`${dotSize} rounded-full ${dotColor}`} />
                            <div className={`${dotSize} rounded-full ${dotColor}`} />
                        </div>
                        <div className="flex flex-col justify-between">
                            <div className={`${dotSize} rounded-full ${dotColor}`} />
                            <div className={`${dotSize} rounded-full ${dotColor}`} />
                            <div className={`${dotSize} rounded-full ${dotColor}`} />
                        </div>
                    </div>
                );
            default:
                return null;
        }
    };

    return (
        <div 
            className={`relative bg-gradient-to-b from-white to-slate-200 border-2 border-slate-300 shadow-[0_4px_12px_rgba(0,0,0,0.5),inset_0_2px_4px_rgba(255,255,255,0.8)] ${sizeClasses} ${
                isRolling ? 'animate-spin-fast' : 'transition-transform duration-300 hover:scale-105'
            }`}
            style={{ transform: 'translate3d(0, 0, 0)' }}
        >
            {renderDots()}
        </div>
    );
}
