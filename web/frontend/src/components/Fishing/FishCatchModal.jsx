import React, { useState } from 'react';
import FishVisualStage from './FishVisualStage';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { 
    X, 
    Coins, 
    Ruler, 
    Scale, 
    Sparkles, 
    Crown, 
    Share2, 
    Archive,
    Check
} from 'lucide-react';

export default function FishCatchModal({ result, onClose, onBragSuccess }) {
    if (!result) return null;

    const { status, fish, goldBonus, message, rod, bait } = result;
    const { gameToken } = useAuth();
    const token = gameToken || localStorage.getItem('darkwin_game_session_token');

    const [bragging, setBragging] = useState(false);

    // Xác định màu viền thẻ theo tier
    const getTierColor = (tier) => {
        switch (tier) {
            case 'THAN_THOAI':
                return 'border-red-500 shadow-[0_0_35px_rgba(239,68,68,0.7)]';
            case 'HUYEN_THOAI':
                return 'border-amber-400 shadow-[0_0_30px_rgba(245,158,11,0.7)]';
            case 'CUC_HIEM':
                return 'border-purple-500 shadow-[0_0_25px_rgba(168,85,247,0.6)]';
            case 'HIEM':
                return 'border-cyan-400 shadow-[0_0_20px_rgba(6,182,212,0.5)]';
            default:
                return 'border-emerald-500/70 shadow-[0_0_15px_rgba(16,185,129,0.4)]';
        }
    };

    // Xử lý Khoe & Cất
    const handleBragAndClose = async () => {
        if (bragging || !token || !fish) return;
        setBragging(true);
        try {
            await api.bragFish({
                fishName: fish.name,
                rarity: fish.rarity,
                price: fish.price,
                isKing: fish.isKing
            }, token);
            if (onBragSuccess) onBragSuccess();
        } catch (err) {
            console.error('Lỗi khi khoe cá:', err);
        } finally {
            setBragging(false);
            onClose();
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            {/* Backdrop */}
            <div 
                onClick={onClose}
                className="fixed inset-0 bg-black/85 backdrop-blur-md transition-opacity animate-in fade-in duration-200" 
            />

            {/* Thẻ Bài RPG 3D Hologram */}
            <div className={`relative w-full max-w-sm rounded-3xl bg-[#0a1120] border-2 ${
                status === 'snapped'
                    ? 'border-rose-600 shadow-[0_0_30px_rgba(225,29,72,0.6)]'
                    : status === 'treasure'
                        ? 'border-amber-400 shadow-[0_0_35px_rgba(245,158,11,0.8)]'
                        : getTierColor(fish?.tier)
            } p-5 z-10 select-none animate-in zoom-in-95 duration-200 text-center flex flex-col justify-between overflow-hidden shadow-2xl`}>

                {/* Nút Đóng góc trên */}
                <button
                    onClick={onClose}
                    className="absolute top-3 right-3 p-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-slate-300 hover:text-white transition-all active:scale-90 z-30"
                >
                    <X className="w-5 h-5" />
                </button>

                {/* SÂN KHẤU VISUAL TRUNG TÂM (FISH VISUAL STAGE) */}
                <div className="mb-3">
                    <FishVisualStage 
                        status={status}
                        fish={fish}
                        goldBonus={goldBonus}
                        isKing={fish?.isKing}
                    />
                </div>

                {/* ========================================================= */}
                {/* THÔNG TIN CHI TIẾT CỦA CÁ THU HOẠCH                       */}
                {/* ========================================================= */}
                {status === 'fish' && fish && (
                    <div className="space-y-2.5 mb-2">
                        {/* Huy Hiệu Cá Kỷ Lục */}
                        {fish.isKing && (
                            <div className="py-1 px-3 rounded-full bg-gradient-to-r from-amber-400 via-rose-500 to-cyan-400 text-slate-950 font-orbitron font-black text-[11px] shadow-glow-amber animate-pulse inline-flex items-center space-x-1 mx-auto">
                                <span>👑</span>
                                <span>KING SIZE (CÁ KỶ LỤC)</span>
                                <span>👑</span>
                            </div>
                        )}

                        {/* Tên loài cá & Phân hạng */}
                        <div>
                            <h3 className="font-orbitron font-black text-xl text-slate-100 uppercase tracking-wider">
                                {fish.name}
                            </h3>
                            <span className="text-[11px] font-mono font-bold text-cyan-400 tracking-widest uppercase">
                                {fish.rarity}
                            </span>
                        </div>

                        {/* Chỉ số thực tế: Chiều dài & Cân nặng */}
                        <div className="grid grid-cols-2 gap-2 p-2.5 rounded-2xl bg-black/60 border border-white/10 text-left">
                            <div className="flex items-center space-x-2">
                                <Ruler className="w-4 h-4 text-cyan-400" />
                                <div>
                                    <span className="text-[9px] font-mono text-slate-400 block uppercase">Chiều Dài</span>
                                    <span className="font-orbitron font-bold text-xs text-slate-100">
                                        {fish.sizeCm} cm
                                    </span>
                                </div>
                            </div>
                            <div className="flex items-center space-x-2">
                                <Scale className="w-4 h-4 text-purple-400" />
                                <div>
                                    <span className="text-[9px] font-mono text-slate-400 block uppercase">Cân Nặng</span>
                                    <span className="font-orbitron font-bold text-xs text-slate-100">
                                        {fish.weightKg} kg
                                    </span>
                                </div>
                            </div>
                        </div>

                        {/* Giá trị quy đổi Xu */}
                        <div className="p-2.5 rounded-2xl bg-emerald-950/40 border border-emerald-500/40 flex items-center justify-between">
                            <span className="text-xs font-mono text-emerald-400 font-bold uppercase">
                                Giá Trị Ước Tính:
                            </span>
                            <div className="flex items-center space-x-1 font-orbitron font-black text-base text-amber-300 drop-shadow-[0_0_10px_rgba(245,158,11,0.6)]">
                                <Coins className="w-4 h-4 text-amber-400" />
                                <span>+{fish.price?.toLocaleString('vi-VN')}</span>
                                <span className="text-[10px] font-mono text-amber-400">XU</span>
                            </div>
                        </div>
                    </div>
                )}

                {/* Thông báo nếu là Đứt Dây, Rương Báu hoặc Rác */}
                {status !== 'fish' && (
                    <div className="space-y-1 my-2">
                        <p className="text-xs text-slate-300 px-2 leading-relaxed">
                            {message}
                        </p>
                    </div>
                )}

                {/* Độ bền cần & mồi còn lại */}
                {(rod || bait) && (
                    <div className="flex items-center justify-center space-x-3 text-[10px] font-mono text-slate-400 py-1.5 border-t border-white/10">
                        {rod && <span>Cần: {rod.uses_left} lượt</span>}
                        {rod && bait && <span>•</span>}
                        {bait && <span>Mồi: {bait.uses_left} lượt</span>}
                    </div>
                )}

                {/* ========================================================= */}
                {/* 2 NÚT HÀNH ĐỘNG Ở ĐÁY                                      */}
                {/* ========================================================= */}
                {status === 'fish' && fish ? (
                    <div className="grid grid-cols-2 gap-2 mt-2">
                        {/* Nút 1: Cất Vào Túi (Im Lặng) */}
                        <button
                            onClick={onClose}
                            className="py-3 rounded-2xl bg-slate-800/90 hover:bg-slate-700/90 text-slate-300 border border-slate-700 font-orbitron font-bold text-xs uppercase tracking-wider transition-all active:scale-95 flex items-center justify-center space-x-1.5"
                        >
                            <Archive className="w-3.5 h-3.5 text-slate-400" />
                            <span>Cất Vào Túi</span>
                        </button>

                        {/* Nút 2: Khoe & Cất 📢 (Broadcast qua SSE) */}
                        <button
                            onClick={handleBragAndClose}
                            disabled={bragging}
                            className="py-3 rounded-2xl bg-gradient-to-r from-amber-500 via-yellow-400 to-amber-500 hover:brightness-110 text-slate-950 font-orbitron font-extrabold text-xs uppercase tracking-wider shadow-[0_0_20px_rgba(245,158,11,0.6)] transition-all active:scale-95 flex items-center justify-center space-x-1.5"
                        >
                            {bragging ? (
                                <span className="w-3.5 h-3.5 border-2 border-slate-950 border-t-transparent rounded-full animate-spin" />
                            ) : (
                                <Share2 className="w-3.5 h-3.5 text-slate-950" />
                            )}
                            <span>Khoe & Cất 📢</span>
                        </button>
                    </div>
                ) : (
                    <button
                        onClick={onClose}
                        className="w-full mt-2 py-3 rounded-2xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 font-orbitron font-extrabold text-xs text-white uppercase tracking-wider shadow-lg active:scale-98 transition-all"
                    >
                        XÁC NHẬN
                    </button>
                )}

            </div>
        </div>
    );
}
