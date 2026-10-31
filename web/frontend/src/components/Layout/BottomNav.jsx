import React from 'react';
import { 
    Flame, 
    Dices, 
    ShoppingBag, 
    User 
} from 'lucide-react';

export default function BottomNav({ activeTab = 'home', onTabChange }) {
    const navItems = [
        {
            id: 'home',
            label: 'Sảnh Chính',
            icon: Flame,
        },
        {
            id: 'games',
            label: 'Trò Chơi',
            icon: Dices,
        },
        {
            id: 'shop',
            label: 'Cửa Hàng',
            icon: ShoppingBag,
        },
        {
            id: 'profile',
            label: 'Hồ Sơ',
            icon: User,
        }
    ];

    return (
        <div className="fixed bottom-3 left-0 right-0 z-40 px-3 pointer-events-none mb-[env(safe-area-inset-bottom,0px)]">
            <nav className="max-w-[456px] mx-auto p-1.5 rounded-2xl bg-[#0b1320]/90 backdrop-blur-md border border-cyan-900/40 shadow-[0_10px_30px_rgba(0,0,0,0.7)] pointer-events-auto">
                <div className="grid grid-cols-4 gap-1.5">
                    {navItems.map((item) => {
                        const Icon = item.icon;
                        const isActive = activeTab === item.id;

                        return (
                            <button
                                key={item.id}
                                onClick={() => onTabChange(item.id)}
                                className={`flex flex-col items-center justify-center py-2 px-1 rounded-xl transition-all duration-200 active:scale-95 ${
                                    isActive
                                        ? 'bg-cyan-950/60 border border-cyan-500/40 text-cyan-400 shadow-[0_0_14px_rgba(6,182,212,0.25)] font-bold scale-[1.02]'
                                        : 'border border-transparent text-slate-400 hover:text-slate-200 hover:bg-white/[0.03]'
                                }`}
                            >
                                <Icon className={`w-5 h-5 transition-transform ${isActive ? 'scale-110 drop-shadow-[0_0_8px_rgba(6,182,212,0.5)]' : ''}`} />
                                <span className="text-[10px] tracking-tight mt-1 font-medium select-none">
                                    {item.label}
                                </span>
                            </button>
                        );
                    })}
                </div>
            </nav>
        </div>
    );
}
