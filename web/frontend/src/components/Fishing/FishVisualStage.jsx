import React from 'react';
import { 
    Sparkles, 
    Flame, 
    Zap, 
    Waves, 
    Crown, 
    Coins, 
    ShieldAlert, 
    Compass,
    Eye
} from 'lucide-react';

/**
 * COMPONENT: FishVisualStage
 * Sân khấu hoạt họa trực quan chi tiết cho 16 loài cá + 3 sự kiện đặc biệt.
 * Thiết kế phong cách Cyberpunk Holographic Aquarium, viền và hiệu ứng ánh xạ chuẩn 1:1 theo cấp độ.
 */
export default function FishVisualStage({ status, fish, goldBonus, isKing }) {

    // Xác định sự kiện hoặc tên loài cá
    const fishName = fish?.name || '';
    const tier = fish?.tier || 'THUONG';

    return (
        <div className="relative w-full h-48 rounded-2xl overflow-hidden bg-[#070d19] border border-white/10 select-none shadow-inner flex items-center justify-center">

            {/* ========================================================= */}
            {/* LỚP NỀN: THỦY CUNG CYBERPUNK (DYNAMIC AQUARIUM BACKGROUND) */}
            {/* ========================================================= */}
            <div className="absolute inset-0 bg-gradient-to-b from-[#060c18] via-[#09152b] to-[#040813] opacity-95" />

            {/* Lưới tọa độ đáy biển Hologram */}
            <div 
                className="absolute inset-0 opacity-15 pointer-events-none"
                style={{
                    backgroundImage: 'linear-gradient(rgba(6,182,212,0.3) 1px, transparent 1px), linear-gradient(90deg, rgba(6,182,212,0.3) 1px, transparent 1px)',
                    backgroundSize: '24px 24px',
                    transform: 'perspective(300px) rotateX(45deg) scale(1.5)',
                    transformOrigin: 'bottom center'
                }}
            />

            {/* CRT Scanline và Glow Vignette */}
            <div className="absolute inset-0 crt-overlay opacity-30 pointer-events-none z-10" />
            <div className="absolute inset-0 cinematic-vignette opacity-70 pointer-events-none z-10" />

            {/* ========================================================= */}
            {/* SỰ KIỆN 1: ĐỨT DÂY CÂU (LINE SNAPPED)                     */}
            {/* ========================================================= */}
            {status === 'snapped' && (
                <div className="relative z-20 flex flex-col items-center justify-center space-y-2 animate-in zoom-in duration-300">
                    {/* Sợi cước đứt tóe tia lửa */}
                    <div className="relative w-28 h-28 flex items-center justify-center">
                        <svg className="w-24 h-24 text-rose-500 animate-pulse" viewBox="0 0 100 100" fill="none">
                            {/* Dây cước đứt */}
                            <path d="M 10 20 Q 30 40 45 45" stroke="#38bdf8" strokeWidth="2.5" strokeDasharray="4 2" />
                            <path d="M 55 55 Q 70 60 90 80" stroke="#38bdf8" strokeWidth="2.5" strokeDasharray="4 2" />
                            {/* Điểm đứt tóe điện */}
                            <circle cx="50" cy="50" r="12" fill="rgba(244,63,94,0.3)" />
                            <path d="M 45 45 L 55 55 M 55 45 L 45 55" stroke="#f43f5e" strokeWidth="3" strokeLinecap="round" />
                            {/* Tia lửa */}
                            <path d="M 50 35 L 53 45 L 47 48 L 54 58 L 46 65" stroke="#fbbf24" strokeWidth="2" fill="none" className="animate-ping" />
                        </svg>
                        <div className="absolute -bottom-1 text-xs font-mono font-bold text-rose-400 bg-black/80 px-2 py-0.5 rounded border border-rose-500/50">
                            SNAPPED! ⚡
                        </div>
                    </div>
                    <div className="flex items-center space-x-1 text-rose-400 text-xs font-mono tracking-widest uppercase">
                        <span>💥 CÁ SỔNG • ĐỨT CƯỚC</span>
                    </div>
                </div>
            )}

            {/* ========================================================= */}
            {/* SỰ KIỆN 2: RƯƠNG BÁU BIỂN CỔ (ANCIENT TREASURE CHEST)     */}
            {/* ========================================================= */}
            {status === 'treasure' && (
                <div className="relative z-20 flex flex-col items-center justify-center animate-in zoom-in duration-300">
                    {/* Hào quang vàng xoay */}
                    <div className="absolute w-40 h-40 rounded-full bg-gradient-to-r from-amber-500/20 via-yellow-400/30 to-amber-600/20 animate-spin" style={{ animationDuration: '10s' }} />

                    <div className="relative w-32 h-28 rounded-2xl overflow-hidden border border-amber-400/60 shadow-[0_0_25px_rgba(245,158,11,0.5)] bg-black/60 flex items-center justify-center">
                        <img 
                            src="/assets/fishing/treasure_chest.gif" 
                            alt="Treasure Chest"
                            onError={(e) => {
                                e.target.onerror = null;
                                e.target.src = 'https://i.giphy.com/media/l3q2XqI6RlwCPmqdO/giphy.gif';
                            }}
                            className="w-full h-full object-cover object-center"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent pointer-events-none" />
                    </div>

                    <div className="mt-2 flex items-center space-x-1 px-3 py-0.5 rounded-full bg-amber-950/90 border border-amber-400/80 text-amber-300 text-xs font-mono font-bold shadow-glow-amber">
                        <Coins className="w-3.5 h-3.5 text-amber-400 animate-bounce" />
                        <span>+{goldBonus?.toLocaleString('vi-VN')} XU</span>
                    </div>
                </div>
            )}

            {/* ========================================================= */}
            {/* SỰ KIỆN 3: LỐP XE CŨ PHẾ LIỆU (OLD TIRED TRASH)           */}
            {/* ========================================================= */}
            {(status === 'trash' || fishName.includes('Lốp Xe')) && (
                <div className="relative z-20 flex flex-col items-center justify-center space-y-2 animate-in zoom-in duration-300">
                    <div className="relative w-28 h-28 flex items-center justify-center">
                        {/* Ruồi bay vo ve */}
                        <span className="absolute top-2 left-3 text-xs animate-bounce" style={{ animationDuration: '1.2s' }}>🪰</span>
                        <span className="absolute top-4 right-4 text-xs animate-bounce" style={{ animationDuration: '0.8s' }}>🪰</span>
                        
                        {/* Lốp xe rỉ sét nhỏ giọt */}
                        <div className="w-20 h-20 rounded-full border-8 border-slate-700 bg-slate-900 shadow-2xl flex items-center justify-center relative">
                            <div className="w-8 h-8 rounded-full border-4 border-slate-800 bg-black flex items-center justify-center">
                                <span className="w-2 h-2 rounded-full bg-amber-700" />
                            </div>
                            {/* Vết nứt rêu mốc */}
                            <span className="absolute bottom-1 right-2 text-[10px]">💧</span>
                            <span className="absolute top-1 left-2 text-[10px] text-emerald-600">🌿</span>
                        </div>
                    </div>
                    <div className="px-2.5 py-0.5 rounded-full bg-slate-900 border border-slate-600 text-slate-400 text-[10px] font-mono uppercase">
                        RÁC BIỂN • 500 XU VE CHAI
                    </div>
                </div>
            )}

            {/* ========================================================= */}
            {/* CÂU TRÚNG CÁ: RENDER THEO 5 TIER & 16 LOÀI                */}
            {/* ========================================================= */}
            {status === 'fish' && fish && !fishName.includes('Lốp Xe') && (
                <div className="relative z-20 w-full h-full flex flex-col items-center justify-center">

                    {/* ----------------------------------------------------- */}
                    {/* TIER 5: THAN_THOAI (Leviathan, Poseidon)              */}
                    {/* ----------------------------------------------------- */}
                    {tier === 'THAN_THOAI' && (
                        <div className="relative w-full h-full flex flex-col items-center justify-center animate-shake">
                            {/* Lửa đỏ / Sấm sét nền */}
                            <div className="absolute inset-0 bg-gradient-to-t from-red-950/60 via-rose-900/30 to-transparent pointer-events-none" />
                            <div className="absolute top-2 left-4 text-yellow-300 animate-ping text-base">⚡</div>
                            <div className="absolute top-3 right-6 text-red-400 animate-ping text-sm" style={{ animationDelay: '300ms' }}>⚡</div>

                            {/* Sinh vật */}
                            <div className="relative w-36 h-28 flex items-center justify-center">
                                <div className="absolute inset-0 rounded-full bg-red-600/30 blur-xl animate-pulse" />
                                <div className="text-7xl transform hover:scale-110 transition-transform filter drop-shadow-[0_0_20px_rgba(239,68,68,0.9)] animate-bounce" style={{ animationDuration: '2.5s' }}>
                                    {fishName.includes('Poseidon') ? '🔱' : '🦑'}
                                </div>
                            </div>

                            {/* Dòng hào quang */}
                            <div className="flex items-center space-x-1.5 px-3 py-0.5 rounded-full bg-gradient-to-r from-red-600 to-rose-600 text-white font-orbitron font-black text-[10px] uppercase shadow-glow-rose mt-1">
                                <Flame className="w-3.5 h-3.5 text-amber-300" />
                                <span>CẤP ĐỘ THẦN THOẠI</span>
                                <Flame className="w-3.5 h-3.5 text-amber-300" />
                            </div>
                        </div>
                    )}

                    {/* ----------------------------------------------------- */}
                    {/* TIER 4: HUYEN_THOAI (Cá Rồng Hoàng Kim, Cá Thần Tài) */}
                    {/* ----------------------------------------------------- */}
                    {tier === 'HUYEN_THOAI' && (
                        <div className="relative w-full h-full flex flex-col items-center justify-center">
                            {/* Hào quang mặt trời xoay tròn */}
                            <div 
                                className="absolute w-36 h-36 rounded-full border-2 border-dashed border-amber-400/40 animate-spin"
                                style={{ animationDuration: '16s' }}
                            />
                            <div className="absolute inset-0 bg-gradient-to-t from-amber-950/50 via-transparent to-transparent pointer-events-none" />

                            {/* Hạt bụi vàng rơi */}
                            <div className="absolute top-3 left-8 text-amber-300 text-xs animate-pulse">✨</div>
                            <div className="absolute top-6 right-10 text-yellow-400 text-xs animate-pulse" style={{ animationDelay: '400ms' }}>⭐</div>
                            <div className="absolute bottom-4 left-12 text-amber-200 text-xs animate-pulse" style={{ animationDelay: '700ms' }}>✨</div>

                            {/* Sinh vật */}
                            <div className="relative w-36 h-28 flex items-center justify-center">
                                <div className="absolute inset-0 rounded-full bg-amber-500/25 blur-xl animate-pulse" />
                                <div className="text-7xl transform hover:scale-110 transition-transform filter drop-shadow-[0_0_20px_rgba(245,158,11,0.9)] animate-bounce" style={{ animationDuration: '3s' }}>
                                    {fishName.includes('Rồng') ? '🐉' : '✨'}
                                </div>
                            </div>

                            {/* Badge Huyền Thoại */}
                            <div className="flex items-center space-x-1.5 px-3 py-0.5 rounded-full bg-gradient-to-r from-amber-500 to-yellow-400 text-slate-950 font-orbitron font-black text-[10px] uppercase shadow-glow-amber mt-1">
                                <Crown className="w-3 h-3 text-slate-950" />
                                <span>HUYỀN THOẠI HOÀNG KIM</span>
                            </div>
                        </div>
                    )}

                    {/* ----------------------------------------------------- */}
                    {/* TIER 3: CUC_HIEM (Cá Mập Trắng, Cá Voi Sát Thủ...)     */}
                    {/* ----------------------------------------------------- */}
                    {tier === 'CUC_HIEM' && (
                        <div className="relative w-full h-full flex flex-col items-center justify-center">
                            {/* Nước sâu tối tăm viền tím */}
                            <div className="absolute inset-0 bg-gradient-to-t from-purple-950/60 via-indigo-950/30 to-transparent pointer-events-none" />
                            <div className="absolute inset-0 border border-purple-500/30 rounded-2xl animate-pulse pointer-events-none" />

                            {/* Sinh vật biển sâu */}
                            <div className="relative w-36 h-28 flex items-center justify-center">
                                <div className="absolute inset-0 rounded-full bg-purple-600/30 blur-xl animate-pulse" />
                                <div className="text-7xl transform hover:scale-110 transition-transform filter drop-shadow-[0_0_18px_rgba(168,85,247,0.8)] animate-pulse">
                                    {fishName.includes('Mập') ? '🦈' : fishName.includes('Voi') ? '🐋' : '🐉'}
                                </div>
                            </div>

                            {/* Badge Cực Hiếm */}
                            <div className="flex items-center space-x-1 px-3 py-0.5 rounded-full bg-purple-950 border border-purple-400/80 text-purple-300 font-orbitron font-bold text-[10px] uppercase shadow-[0_0_15px_rgba(168,85,247,0.5)] mt-1">
                                <Eye className="w-3 h-3 text-purple-400 animate-pulse" />
                                <span>QUÁI VẬT VỰC THẲM</span>
                            </div>
                        </div>
                    )}

                    {/* ----------------------------------------------------- */}
                    {/* TIER 2: HIEM (Cá Hồi, Cá Tầm, Cá Ngừ, Cá Chình)       */}
                    {/* ----------------------------------------------------- */}
                    {tier === 'HIEM' && (
                        <div className="relative w-full h-full flex flex-col items-center justify-center">
                            {/* Sóng xung kích tỏa tròn */}
                            <div className="absolute w-24 h-24 rounded-full border border-cyan-400/40 animate-ping pointer-events-none" />
                            <div className="absolute inset-0 bg-gradient-to-t from-cyan-950/40 via-transparent to-transparent pointer-events-none" />

                            {/* Sinh vật */}
                            <div className="relative w-36 h-28 flex items-center justify-center">
                                <div className="absolute inset-0 rounded-full bg-cyan-500/20 blur-lg" />
                                <div className="text-7xl transform hover:scale-105 transition-transform filter drop-shadow-[0_0_15px_rgba(6,182,212,0.8)] animate-bounce" style={{ animationDuration: '2.8s' }}>
                                    {fishName.includes('Chình') ? '🐍' : '🐠'}
                                </div>
                            </div>

                            {/* Badge Hiếm */}
                            <div className="flex items-center space-x-1 px-3 py-0.5 rounded-full bg-cyan-950 border border-cyan-400/70 text-cyan-300 font-orbitron font-bold text-[10px] uppercase shadow-glow-cyan mt-1">
                                <Waves className="w-3 h-3 text-cyan-400" />
                                <span>CÁ HIẾM DẠ QUANG</span>
                            </div>
                        </div>
                    )}

                    {/* ----------------------------------------------------- */}
                    {/* TIER 1: THUONG (Cá Rô, Cá Chép, Cá Trắm, Cá Lóc...)  */}
                    {/* ----------------------------------------------------- */}
                    {tier === 'THUONG' && (
                        <div className="relative w-full h-full flex flex-col items-center justify-center">
                            {/* Bong bóng nước sủi bọt nổi lên */}
                            <div className="absolute bottom-2 left-8 w-2 h-2 rounded-full border border-emerald-400/60 animate-bounce" style={{ animationDuration: '1.5s' }} />
                            <div className="absolute bottom-4 right-10 w-3 h-3 rounded-full border border-teal-400/60 animate-bounce" style={{ animationDuration: '2s' }} />
                            <div className="absolute bottom-1 left-20 w-1.5 h-1.5 rounded-full border border-cyan-400/60 animate-bounce" style={{ animationDuration: '1.2s' }} />

                            {/* Sinh vật cá bơi lượn uốn đuôi */}
                            <div className="relative w-36 h-28 flex items-center justify-center">
                                <div className="absolute inset-0 rounded-full bg-emerald-500/15 blur-md" />
                                <div className="text-7xl transform hover:scale-105 transition-transform filter drop-shadow-[0_0_10px_rgba(16,185,129,0.6)] animate-bounce" style={{ animationDuration: '2s' }}>
                                    🐟
                                </div>
                            </div>

                            {/* Badge Thường */}
                            <div className="flex items-center space-x-1 px-3 py-0.5 rounded-full bg-emerald-950 border border-emerald-500/50 text-emerald-300 font-orbitron font-bold text-[10px] uppercase mt-1">
                                <span>THỦY SẢN NƯỚC NGỌT</span>
                            </div>
                        </div>
                    )}

                </div>
            )}

            {/* Huy hiệu King Size lơ lửng nếu có */}
            {isKing && (
                <div className="absolute top-2 right-2 z-30 px-2 py-0.5 rounded-full bg-gradient-to-r from-amber-400 to-yellow-300 text-slate-950 font-orbitron font-black text-[9px] uppercase tracking-wider shadow-glow-amber animate-pulse flex items-center space-x-1">
                    <span>👑</span>
                    <span>KING SIZE</span>
                </div>
            )}

        </div>
    );
}
