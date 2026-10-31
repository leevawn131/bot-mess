import React, { useState, useEffect } from 'react';
import { useGame } from '../../context/GameContext';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../api/client';
import { 
    X, 
    Coins, 
    Trash2, 
    Crown, 
    ShoppingBag, 
    Ruler, 
    Scale, 
    RefreshCw,
    Sparkles
} from 'lucide-react';

export default function FishBasketDrawer({ isOpen, onClose, onFishSold }) {
    const { updateBalance } = useGame();
    const { gameToken } = useAuth();
    const token = gameToken || localStorage.getItem('darkwin_game_session_token');

    const [loading, setLoading] = useState(true);
    const [basketData, setBasketData] = useState({ count: 0, totalValue: 0, kingCount: 0, fishList: [] });
    const [selling, setSelling] = useState(false);
    const [sellResult, setSellResult] = useState(null);
    const [toastMsg, setToastMsg] = useState(null);

    const fetchBasket = async () => {
        if (!token) return;
        setLoading(true);
        try {
            const res = await api.getFishingBasket(token);
            if (res.success) {
                setBasketData(res);
            }
        } catch (err) {
            console.error('Lỗi tải giỏ cá:', err);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        if (isOpen) {
            fetchBasket();
            setSellResult(null);
            setToastMsg(null);
        }
    }, [isOpen]);

    // Xử lý bán toàn bộ cá
    const handleSellAll = async () => {
        if (selling || basketData.count === 0 || !token) return;

        setSelling(true);
        try {
            const res = await api.sellAllFish(token);
            if (res.success) {
                setSellResult(res);
                if (res.newBalance !== undefined) {
                    updateBalance(res.newBalance);
                }
                if (onFishSold) onFishSold(res);
                fetchBasket();
            } else {
                setToastMsg(res.message || 'Chưa thể bán cá lúc này.');
            }
        } catch (err) {
            setToastMsg(err.message || 'Lỗi khi bán cá.');
        } finally {
            setSelling(false);
        }
    };

    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 z-50 flex flex-col justify-end">
            {/* Backdrop */}
            <div 
                onClick={onClose}
                className="fixed inset-0 bg-black/80 backdrop-blur-sm transition-opacity animate-in fade-in duration-200" 
            />

            {/* Bottom Sheet Drawer */}
            <div className="relative w-full max-w-[480px] mx-auto bg-[#0b1322]/95 backdrop-blur-2xl border-t border-cyan-500/40 rounded-t-3xl p-5 shadow-[0_-10px_35px_rgba(0,0,0,0.8)] z-10 animate-in slide-in-from-bottom max-h-[85vh] flex flex-col overflow-hidden select-none">
                
                {/* Thanh gạt đóng */}
                <div 
                    onClick={onClose}
                    className="w-12 h-1.5 bg-slate-600 rounded-full mx-auto mb-3 cursor-pointer hover:bg-slate-400 transition-colors"
                />

                {/* Header Drawer */}
                <div className="flex items-center justify-between pb-3 border-b border-white/10 mb-3">
                    <div className="flex items-center space-x-2">
                        <div className="w-8 h-8 rounded-xl bg-cyan-500/20 border border-cyan-400/40 flex items-center justify-center text-cyan-300 shadow-glow-cyan">
                            🐟
                        </div>
                        <div>
                            <h3 className="font-orbitron font-extrabold text-sm text-slate-100 uppercase tracking-wide flex items-center space-x-1.5">
                                <span>GIỎ CÁ CỦA BẠN</span>
                                <span className="px-2 py-0.2 rounded-full bg-cyan-950 border border-cyan-500/50 text-[10px] font-mono text-cyan-300">
                                    {basketData.count} CON
                                </span>
                            </h3>
                            <p className="text-[10px] text-slate-400 font-mono">
                                THU HOẠCH TỪ HỒ CÂU THẾ GIỚI NÀY
                            </p>
                        </div>
                    </div>

                    <div className="flex items-center space-x-1">
                        <button
                            onClick={fetchBasket}
                            className="p-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition-all active:scale-95"
                            title="Làm mới"
                        >
                            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                        </button>
                        <button
                            onClick={onClose}
                            className="p-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition-all active:scale-95"
                        >
                            <X className="w-5 h-5" />
                        </button>
                    </div>
                </div>

                {/* Toast thông báo bán thành công */}
                {sellResult && (
                    <div className="p-3 rounded-2xl bg-emerald-950/80 border border-emerald-500/60 text-center space-y-1 mb-3 animate-in zoom-in-95 duration-200">
                        <div className="inline-flex items-center space-x-1 text-emerald-300 text-xs font-bold">
                            <Sparkles className="w-4 h-4 text-amber-400" />
                            <span>{sellResult.message}</span>
                        </div>
                    </div>
                )}

                {toastMsg && (
                    <div className="p-2.5 rounded-xl bg-rose-950/80 border border-rose-500/60 text-rose-300 text-xs text-center font-medium mb-3">
                        {toastMsg}
                    </div>
                )}

                {/* Danh Sách Cá Trong Giỏ */}
                <div className="flex-1 overflow-y-auto space-y-2 pr-1 my-1">
                    {loading ? (
                        <div className="py-12 text-center space-y-2">
                            <div className="w-8 h-8 border-2 border-cyan-400 border-t-transparent rounded-full animate-spin mx-auto" />
                            <p className="text-xs font-mono text-slate-400">Đang kiểm tra giỏ cá...</p>
                        </div>
                    ) : basketData.fishList.length === 0 ? (
                        <div className="py-12 text-center space-y-3">
                            <div className="w-16 h-16 rounded-3xl bg-slate-900 border border-white/10 flex items-center justify-center text-3xl mx-auto opacity-70">
                                🎣
                            </div>
                            <div className="space-y-1">
                                <h4 className="font-orbitron font-bold text-sm text-slate-300">
                                    GIỎ CÁ ĐANG TRỐNG
                                </h4>
                                <p className="text-xs text-slate-500 max-w-xs mx-auto">
                                    Bạn chưa câu được con cá nào ở hồ này. Hãy lắp cần và quăng câu ngay nhé!
                                </p>
                            </div>
                        </div>
                    ) : (
                        basketData.fishList.map((fish) => (
                            <div 
                                key={fish.id}
                                className={`p-2.5 rounded-2xl border transition-all flex items-center justify-between ${
                                    fish.isKing 
                                        ? 'bg-amber-950/30 border-amber-500/50 shadow-[0_0_10px_rgba(245,158,11,0.2)]'
                                        : 'bg-slate-950/70 border-white/10'
                                }`}
                            >
                                <div className="flex items-center space-x-2.5 min-w-0">
                                    <div className="w-10 h-10 rounded-xl bg-slate-900 border border-white/10 flex items-center justify-center text-xl shrink-0">
                                        {fish.isKing ? '👑' : fish.name.includes('Lốp Xe') ? '🛞' : '🐟'}
                                    </div>
                                    <div className="min-w-0">
                                        <div className="flex items-center space-x-1.5">
                                            <span className="font-bold text-xs text-slate-200 truncate block">
                                                {fish.name}
                                            </span>
                                            {fish.isKing && (
                                                <span className="px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 text-[8px] font-bold border border-amber-400/40 shrink-0">
                                                    KING
                                                </span>
                                            )}
                                        </div>
                                        <div className="flex items-center space-x-2 text-[10px] text-slate-400 font-mono mt-0.5">
                                            <span className="text-cyan-400">{fish.rarity}</span>
                                            <span>•</span>
                                            <span>{fish.sizeCm}cm</span>
                                            <span>•</span>
                                            <span>{fish.weightKg}kg</span>
                                        </div>
                                    </div>
                                </div>

                                <div className="text-right shrink-0">
                                    <div className="flex items-center space-x-1 font-orbitron font-bold text-xs text-emerald-300">
                                        <Coins className="w-3 h-3 text-amber-400" />
                                        <span>+{fish.price?.toLocaleString('vi-VN')}</span>
                                    </div>
                                    <span className="text-[9px] font-mono text-slate-500">
                                        {fish.caughtAt ? new Date(fish.caughtAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : ''}
                                    </span>
                                </div>
                            </div>
                        ))
                    )}
                </div>

                {/* Thanh Đáy Cố Định: Tổng Giá Trị & Nút Bán Toàn Bộ */}
                <div className="pt-3 border-t border-white/10 mt-2 space-y-2">
                    <div className="flex items-center justify-between px-1 text-xs">
                        <span className="font-mono text-slate-400">Tổng giá trị ước tính:</span>
                        <div className="flex items-center space-x-1 font-orbitron font-black text-base text-amber-300">
                            <Coins className="w-4 h-4 text-amber-400" />
                            <span>{basketData.totalValue?.toLocaleString('vi-VN')}</span>
                            <span className="text-[10px] font-mono">XU</span>
                        </div>
                    </div>

                    <button
                        onClick={handleSellAll}
                        disabled={selling || basketData.count === 0}
                        className={`w-full py-3 rounded-2xl font-orbitron font-extrabold text-sm uppercase tracking-wider flex items-center justify-center space-x-2 transition-all shadow-xl active:scale-98 ${
                            basketData.count === 0 || selling
                                ? 'bg-slate-800 text-slate-500 border border-white/10 cursor-not-allowed'
                                : 'bg-gradient-to-r from-emerald-600 via-teal-500 to-cyan-500 text-white border border-emerald-400/50 hover:brightness-110 shadow-glow-cyan'
                        }`}
                    >
                        {selling ? (
                            <span className="flex items-center space-x-2">
                                <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                <span>ĐANG BÁN CÁ THU XU...</span>
                            </span>
                        ) : (
                            <span className="flex items-center space-x-1.5">
                                <ShoppingBag className="w-4 h-4" />
                                <span>BÁN TOÀN BỘ CÁ LẤY XU ({basketData.count})</span>
                            </span>
                        )}
                    </button>
                </div>

            </div>
        </div>
    );
}
