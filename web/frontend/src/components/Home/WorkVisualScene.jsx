import React, { useState, useEffect } from 'react';
import { 
    Zap, 
    Coins, 
    Flame, 
    Crown, 
    Clock, 
    BatteryLow,
    Radio
} from 'lucide-react';

/**
 * Ánh xạ chi tiết 1:1 cho toàn bộ 22 nghề nghiệp trong bot sang ảnh động Pixel Art riêng biệt
 */
export function getJobAsset(jobName = '') {
    const text = String(jobName).toLowerCase();

    // 1. "đi bán vé số dạo"
    if (/vé số/i.test(text)) {
        return {
            title: 'BÁN VÉ SỐ DẠO',
            sub: 'MƯU SINH ĐÊM MƯA PHỐ THỊ',
            tag: 'STREET VENDOR',
            tagColor: 'text-amber-300 border-amber-500/50 bg-amber-950/80',
            src: '/assets/work/jobs/ban_ve_so.gif',
            fallback: 'https://i.giphy.com/media/Tzgh0G5gRs8ipdHH0U/giphy.gif'
        };
    }
    // 2. "làm phụ hồ"
    if (/phụ hồ/i.test(text)) {
        return {
            title: 'LÀM PHỤ HỒ',
            sub: 'CÔNG TRƯỜNG & BÊ GẠCH XÂY TƯỜNG',
            tag: 'CONSTRUCTION',
            tagColor: 'text-amber-400 border-amber-500/50 bg-amber-950/80',
            src: '/assets/work/jobs/phu_ho.gif',
            fallback: 'https://i.giphy.com/media/OkTvQERl1uKCPTpSf3/giphy.gif'
        };
    }
    // 3. "chạy GrabBike"
    if (/grabbike|grab/i.test(text)) {
        return {
            title: 'CHẠY GRABBIKE',
            sub: 'LƯỚT XE MÁY ĐÊM MƯA NEON',
            tag: 'NEON RIDER',
            tagColor: 'text-emerald-300 border-emerald-500/50 bg-emerald-950/80',
            src: '/assets/work/jobs/grab_bike.gif',
            fallback: 'https://i.giphy.com/media/lkceXNDw4Agryfrwz8/giphy.gif'
        };
    }
    // 4. "đi bưng bê"
    if (/bưng bê/i.test(text)) {
        return {
            title: 'ĐI BƯNG BÊ',
            sub: 'KHAY LY DẠ QUANG CÂN BẰNG',
            tag: 'TRAY BALANCER',
            tagColor: 'text-purple-300 border-purple-500/50 bg-purple-950/80',
            src: '/assets/work/jobs/bung_be.gif',
            fallback: 'https://i.giphy.com/media/pVGsAWjzvXcZW4ZBTE/giphy.gif'
        };
    }
    // 5. "ngồi code dạo"
    if (/code/i.test(text)) {
        return {
            title: 'NGỒI CODE DẠO',
            sub: 'HACKER DEN & PHÒNG TỐI MATRIX',
            tag: 'CYBER CODER',
            tagColor: 'text-emerald-300 border-emerald-500/50 bg-emerald-950/80',
            src: '/assets/work/jobs/code_dao.gif',
            fallback: 'https://i.giphy.com/media/3oz8xQ6746bq8fjBBu/giphy.gif'
        };
    }
    // 6. "nhặt ve chai"
    if (/ve chai/i.test(text)) {
        return {
            title: 'NHẶT VE CHAI',
            sub: 'LỤC LỌI HẺM SÂU PHỐ ẢO',
            tag: 'URBAN SCAVENGER',
            tagColor: 'text-teal-300 border-teal-500/50 bg-teal-950/80',
            src: '/assets/work/jobs/ve_chai.gif',
            fallback: 'https://i.giphy.com/media/QVP7DawXZitKYg3AX5/giphy.gif'
        };
    }
    // 7. "trông xe"
    if (/trông xe/i.test(text)) {
        return {
            title: 'TRÔNG XE ĐÊM',
            sub: 'BẢO VỆ BÃI XE CAO TẦNG',
            tag: 'NIGHT GUARD',
            tagColor: 'text-blue-300 border-blue-500/50 bg-blue-950/80',
            src: '/assets/work/jobs/trong_xe.gif',
            fallback: 'https://i.giphy.com/media/1yld7nW3oQ2IyRubUm/giphy.gif'
        };
    }
    // 8. "phát tờ rơi"
    if (/tờ rơi/i.test(text)) {
        return {
            title: 'PHÁT TỜ RƠI',
            sub: 'ĐỨNG NGÃ TƯ DÒNG NGƯỜI QUA LẠI',
            tag: 'FLYER DISTRIBUTOR',
            tagColor: 'text-yellow-300 border-yellow-500/50 bg-yellow-950/80',
            src: '/assets/work/jobs/phat_to_roi.gif',
            fallback: 'https://i.giphy.com/media/bFGsA5gejr2mgehKin/giphy.gif'
        };
    }
    // 9. "bán trà đá"
    if (/trà đá/i.test(text)) {
        return {
            title: 'QUÁN TRÀ ĐÁ',
            sub: 'VỈA HÈ ẤM TRÀ & ĐIẾU CÀY BỐC KHÓI',
            tag: 'TEA MASTER',
            tagColor: 'text-lime-300 border-lime-500/50 bg-lime-950/80',
            src: '/assets/work/jobs/ban_tra_da.gif',
            fallback: 'https://i.giphy.com/media/8WnwGHs9xpA3e/giphy.gif'
        };
    }
    // 10. "đi đòi nợ thuê"
    if (/đòi nợ/i.test(text)) {
        return {
            title: 'ĐI ĐÒI NỢ THUÊ',
            sub: 'BĂNG ĐẢNG ĐƯỜNG PHỐ ARCADE',
            tag: 'ENFORCER SQUAD',
            tagColor: 'text-rose-400 border-rose-500/50 bg-rose-950/80',
            src: '/assets/work/jobs/doi_no.gif',
            fallback: 'https://i.giphy.com/media/hkqefnFjn2MWVl6xvq/giphy.gif'
        };
    }
    // 11. "làm shipper"
    if (/shipper/i.test(text)) {
        return {
            title: 'LÀM SHIPPER',
            sub: 'GIAO HÀNG HỎA TỐC VƯỢT ĐÊM',
            tag: 'SPEED COURIER',
            tagColor: 'text-cyan-300 border-cyan-500/50 bg-cyan-950/80',
            src: '/assets/work/jobs/shipper.gif',
            fallback: 'https://i.giphy.com/media/lkceXNDw4Agryfrwz8/giphy.gif'
        };
    }
    // 12. "cọ toilet"
    if (/cọ toilet|toilet/i.test(text)) {
        return {
            title: 'CỌ TOILET',
            sub: 'TẨY RỬA SÀN BỌT XÀ PHÒNG',
            tag: 'CLEANING AGENT',
            tagColor: 'text-sky-300 border-sky-500/50 bg-sky-950/80',
            src: '/assets/work/jobs/co_toilet.gif',
            fallback: 'https://i.giphy.com/media/3o7TKTDnUxE0g2fSE8/giphy.gif'
        };
    }
    // 13. "hát rong"
    if (/hát rong|hát/i.test(text)) {
        return {
            title: 'HÁT RONG PHỐ THỊ',
            sub: 'GUITAR & LOA KẸO KÉO NHẤP NHÁY',
            tag: 'STREET BARD',
            tagColor: 'text-fuchsia-300 border-fuchsia-500/50 bg-fuchsia-950/80',
            src: '/assets/work/jobs/hat_rong.gif',
            fallback: 'https://i.giphy.com/media/3o7TKDkDbIDJieKbVm/giphy.gif'
        };
    }
    // 14. "bán kem trộn"
    if (/kem trộn|kem/i.test(text)) {
        return {
            title: 'BÁN KEM TRỘN',
            sub: 'LIVESTREAM KHUẤY KEM TRẮNG SÁNG',
            tag: 'BEAUTY STREAMER',
            tagColor: 'text-pink-300 border-pink-500/50 bg-pink-950/80',
            src: '/assets/work/jobs/kem_tron.gif',
            fallback: 'https://i.giphy.com/media/S1COev4Fd5G2voiqj3/giphy.gif'
        };
    }
    // 15. "cài Win dạo"
    if (/cài win|win/i.test(text)) {
        return {
            title: 'CÀI WIN DẠO',
            sub: 'FIX LỖI MÀN HÌNH XANH BSOD',
            tag: 'TECH SUPPORT',
            tagColor: 'text-blue-300 border-blue-500/50 bg-blue-950/80',
            src: '/assets/work/jobs/cai_win.gif',
            fallback: 'https://i.giphy.com/media/zRkeKuEz07wjjRNY7k/giphy.gif'
        };
    }
    // 16. "thông cống"
    if (/thông cống|cống/i.test(text)) {
        return {
            title: 'THÔNG CỐNG NGẦM',
            sub: 'VẶN VAN ÁP LỰC ĐƯỜNG ỐNG',
            tag: 'SEWER ENGINEER',
            tagColor: 'text-orange-300 border-orange-500/50 bg-orange-950/80',
            src: '/assets/work/jobs/thong_cong.gif',
            fallback: 'https://i.giphy.com/media/13CoXDiaCcCoyk/giphy.gif'
        };
    }
    // 17. "làm nhân viên kho"
    if (/kho/i.test(text)) {
        return {
            title: 'NHÂN VIÊN NHÀ KHO',
            sub: 'LÁI XE NÂNG FORKLIFT BỐC HÀNG',
            tag: 'WAREHOUSE LOGISTICS',
            tagColor: 'text-amber-300 border-amber-500/50 bg-amber-950/80',
            src: '/assets/work/jobs/nhan_vien_kho.gif',
            fallback: 'https://i.giphy.com/media/WwpxQmvGIq91aKw69P/giphy.gif'
        };
    }
    // 18. "phụ quán cà phê"
    if (/cà phê|cafe/i.test(text)) {
        return {
            title: 'PHỤ QUÁN CÀ PHÊ',
            sub: 'BARISTA ÉP MÁY ESPRESSO THƠM NỒNG',
            tag: 'COFFEE BARISTA',
            tagColor: 'text-amber-200 border-amber-500/50 bg-amber-950/80',
            src: '/assets/work/jobs/quan_ca_phe.gif',
            fallback: 'https://i.giphy.com/media/FwmevfiX3FndnYPbag/giphy.gif'
        };
    }
    // 19. "giao nước bình"
    if (/nước bình|giao nước/i.test(text)) {
        return {
            title: 'GIAO NƯỚC BÌNH',
            sub: 'CHỞ NƯỚC 20L NẶNG TRĨU TAY LÁI',
            tag: 'CARGO TRANSPORTER',
            tagColor: 'text-cyan-300 border-cyan-500/50 bg-cyan-950/80',
            src: '/assets/work/jobs/giao_nuoc.gif',
            fallback: 'https://i.giphy.com/media/3oz8xGjX8gCKK4IJYA/giphy.gif'
        };
    }
    // 20. "đứng quầy tiện lợi"
    if (/tiện lợi|quầy/i.test(text)) {
        return {
            title: 'ĐỨNG QUẦY TIỆN LỢI',
            sub: 'THU NGÂN TÍT MÃ VẠCH SIÊU THỊ MINI',
            tag: 'CONVENIENCE CASHIER',
            tagColor: 'text-emerald-300 border-emerald-500/50 bg-emerald-950/80',
            src: '/assets/work/jobs/quay_tien_loi.gif',
            fallback: 'https://i.giphy.com/media/QkpYCRJ7mKdySuSHz6/giphy.gif'
        };
    }
    // 21. "chạy bàn quán lẩu"
    if (/lẩu/i.test(text)) {
        return {
            title: 'CHẠY BÀN QUÁN LẨU',
            sub: 'BƯNG NỒI LẨU NGHI NGÚT KHÓI CAY',
            tag: 'HOTPOT RUNNER',
            tagColor: 'text-rose-300 border-rose-500/50 bg-rose-950/80',
            src: '/assets/work/jobs/quan_lau.gif',
            fallback: 'https://i.giphy.com/media/6WrrQnueNC2o8/giphy.gif'
        };
    }
    // 22. "đóng gói hàng online"
    if (/đóng gói|online/i.test(text)) {
        return {
            title: 'ĐÓNG GÓI HÀNG ONLINE',
            sub: 'DÁN BĂNG DÍNH THÙNG HÀNG TỐC ĐỘ',
            tag: 'PARCEL PACKER',
            tagColor: 'text-violet-300 border-violet-500/50 bg-violet-950/80',
            src: '/assets/work/jobs/dong_goi.gif',
            fallback: 'https://i.giphy.com/media/rGCcBVhjw9VhCno9Jf/giphy.gif'
        };
    }

    // Default fallback
    return {
        title: 'LAO ĐỘNG CYBER',
        sub: 'CÀY CUỐC KIẾM XU CHĂM CHỈ',
        tag: 'WORKER UNIT',
        tagColor: 'text-cyan-300 border-cyan-500/50 bg-cyan-950/80',
        src: '/assets/work/working.gif',
        fallback: 'https://i.giphy.com/media/zRkeKuEz07wjjRNY7k/giphy.gif'
    };
}

/**
 * Ánh xạ chi tiết 1:1 cho toàn bộ 19 trường hợp tai nạn / xui xẻo trong bot
 */
export function getFailAsset(reason = '') {
    const text = String(reason).toLowerCase();

    // 1. "đi bán vé số bị giật mất tập vé"
    if (/giật mất|tập vé/i.test(text)) {
        return {
            title: 'BỊ CƯỚP GIẬT TẬP VÉ',
            sub: 'CƯỚP GIẬT TÁO TỢN TRÊN PHỐ',
            tag: 'STREET SNATCHER // BUSTED',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fails/fail_thief.gif',
            fallback: 'https://i.giphy.com/media/UJosEBI60rAeA/giphy.gif'
        };
    }

    // 2. "làm bồi bàn lỡ tay làm vỡ chồng bát đĩa"
    if (/vỡ chồng bát đĩa|bát đĩa/i.test(text)) {
        return {
            title: 'LÀM VỠ CHỒNG BÁT ĐĨA',
            sub: 'TRƯỢT TAY RƠI ĐĨA XẢY RA THẢM HỌA',
            tag: 'DISHES SMASHED // BROKEN',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fails/fail_dishes.gif',
            fallback: 'https://i.giphy.com/media/kwuTgXxy0H9zW/giphy.gif'
        };
    }

    // 3. "đi chạy Grab vượt đèn đỏ bị công an bắt"
    if (/vượt đèn đỏ|công an/i.test(text)) {
        return {
            title: 'VƯỢT ĐÈN ĐỎ BỊ CÔNG AN TÚM',
            sub: 'CẢNH SÁT GIAO THÔNG TUÝT CÒI',
            tag: 'POLICE PURSUIT // BUSTED',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fail_police.gif',
            fallback: 'https://i.giphy.com/media/sNvE8TIQ5L9tG8I6Vv/giphy.gif'
        };
    }

    // 4. "làm bảo vệ ngủ gật bị trộm dắt mất chiếc xe đạp"
    if (/ngủ gật|xe đạp|dắt mất/i.test(text)) {
        return {
            title: 'NGỦ GẬT MẤT XE ĐẠP',
            sub: 'TRỘM ĐỘT NHẬP DẮT XE TRONG ĐÊM',
            tag: 'NIGHT BURGLARY // STOLEN',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fails/fail_thief.gif',
            fallback: 'https://i.giphy.com/media/UJosEBI60rAeA/giphy.gif'
        };
    }

    // 5. "đi ship hàng bị khách bom hàng"
    if (/bom hàng/i.test(text)) {
        return {
            title: 'BỊ KHÁCH BOM HÀNG',
            sub: 'SHIPPER ÔM ĐƠN HÀNG KHÓC TRONG MƯA',
            tag: 'ORDER BOMBED // REJECTED',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fails/fail_bom_hang.gif',
            fallback: 'https://i.giphy.com/media/U9Fp3ZNzHmOZi/giphy.gif'
        };
    }

    // 6. "ngồi code thuê lỡ tay xóa nhầm database khách hàng"
    if (/database/i.test(text)) {
        return {
            title: 'XÓA NHẦM DATABASE KHÁCH',
            sub: 'DROP DATABASE BAY TOÀN BỘ DỮ LIỆU',
            tag: 'DATABASE WIPED // CRITICAL',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fail_tech.gif',
            fallback: 'https://i.giphy.com/media/26tn33aiTi1jkl6H6/giphy.gif'
        };
    }

    // 7. "đi phụ hồ làm rơi viên gạch trúng chân cai thầu"
    if (/rơi viên gạch|cai thầu|trúng chân/i.test(text)) {
        return {
            title: 'RƠI GẠCH TRÚNG CHÂN CAI THẦU',
            sub: 'TAI NẠN CÔNG TRƯỜNG ĐAU ĐỚN TỘT CÙNG',
            tag: 'FALLING HAZARD // OUCH',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fails/fail_brick.gif',
            fallback: 'https://i.giphy.com/media/4JJA6OjlJAvGqigskx/giphy.gif'
        };
    }

    // 8. "đi phát tờ rơi xả rác bừa bãi bị dân phòng phạt"
    if (/dân phòng|xả rác/i.test(text)) {
        return {
            title: 'BỊ DÂN PHÒNG LẬP BIÊN BẢN',
            sub: 'XẢ RÁC TỜ RƠI BỪA BÃI BỊ PHẠT',
            tag: 'STREET TICKET // FINED',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fail_police.gif',
            fallback: 'https://i.giphy.com/media/sNvE8TIQ5L9tG8I6Vv/giphy.gif'
        };
    }

    // 9. "đang đi làm thì bị người yêu cũ trấn lột"
    if (/người yêu cũ|trấn lột/i.test(text)) {
        return {
            title: 'BỊ NGƯỜI YÊU CŨ TRẤN LỘT',
            sub: 'OAN GIA NGÕ HẸP VỪA MẤT TIỀN VỪA ĐAU TIM',
            tag: 'EXTORTION // HEARTBROKEN',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fails/fail_thief.gif',
            fallback: 'https://i.giphy.com/media/UJosEBI60rAeA/giphy.gif'
        };
    }

    // 10. "đi giao trà sữa bị đổ nguyên đơn, phải đền cả bill"
    if (/trà sữa|đổ nguyên đơn/i.test(text)) {
        return {
            title: 'ĐỔ NGUYÊN ĐƠN TRÀ SỮA',
            sub: 'TRƯỢT XE ĐỔ HẾT LY TRÀ ĐỀN CẢ BILL',
            tag: 'DRINKS SPILLED // RUINED',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fails/fail_spilled_drink.gif',
            fallback: 'https://i.giphy.com/media/13Je0CDtFNAxEY/giphy.gif'
        };
    }

    // 11. "đi phụ bếp cắt nhầm bao tay của bếp trưởng nên bị phạt"
    if (/bếp trưởng|bao tay/i.test(text)) {
        return {
            title: 'BẾP TRƯỞNG NỔI TRẬN LÔI ĐÌNH',
            sub: 'CẮT NHẦM BAO TAY BỊ MẮNG VUỐT MẶT',
            tag: 'KITCHEN RAGE // CHEF MAD',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fails/fail_angry_boss.gif',
            fallback: 'https://i.giphy.com/media/ErMMgafEnm1Py/giphy.gif'
        };
    }

    // 12. "đi trực kho ngủ quên để chuột cắn rách thùng hàng"
    if (/chuột/i.test(text)) {
        return {
            title: 'CHUỘT CẮN RÁCH THÙNG HÀNG',
            sub: 'TRỰC KHO NGỦ QUÊN ĐỂ CHUỘT PHÁ',
            tag: 'WAREHOUSE PEST // DAMAGED',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fails/fail_rat.gif',
            fallback: 'https://i.giphy.com/media/vnFH3JnVOy23e/giphy.gif'
        };
    }

    // 13. "đi chạy bàn bưng nhầm món cho bàn VIP bị bắt đền"
    if (/bàn vip|bưng nhầm/i.test(text)) {
        return {
            title: 'BƯNG NHẦM MÓN BÀN VIP',
            sub: 'KHÁCH VIP NỔI GIẬN ĐÒI BỒI THƯỜNG',
            tag: 'VIP COMPLAINT // PENALIZED',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fails/fail_dishes.gif',
            fallback: 'https://i.giphy.com/media/kwuTgXxy0H9zW/giphy.gif'
        };
    }

    // 14. "đi cài Win dạo quên backup, khách bắt bồi thường"
    if (/backup|cài win/i.test(text)) {
        return {
            title: 'CÀI WIN QUÊN BACKUP DATA',
            sub: 'BAY HẾT TÀI LIỆU KHÁCH BẮT ĐỀN',
            tag: 'NO BACKUP // SYSTEM CRASH',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fail_tech.gif',
            fallback: 'https://i.giphy.com/media/26tn33aiTi1jkl6H6/giphy.gif'
        };
    }

    // 15. "đi phát livestream bán hàng lỡ mồm nói sai giá rồi phải bù"
    if (/livestream|sai giá/i.test(text)) {
        return {
            title: 'NÓI SAI GIÁ TRÊN LIVESTREAM',
            sub: 'LỠ MỒM BÁO GIÁ QUÁ RẺ PHẢI BÙ TIỀN',
            tag: 'STREAM FAIL // BLUNDER',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fails/fail_facepalm.gif',
            fallback: 'https://i.giphy.com/media/XD4qHZpkyUFfq/giphy.gif'
        };
    }

    // 16. "đi làm bảo trì quên khóa van nước làm ngập sàn"
    if (/van nước|ngập sàn/i.test(text)) {
        return {
            title: 'QUÊN KHÓA VAN NGẬP SÀN',
            sub: 'VỠ ĐƯỜNG ỐNG NƯỚC CHẢY LÊNH LÁNG',
            tag: 'PIPE BURST // FLOODED',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fails/fail_water.gif',
            fallback: 'https://i.giphy.com/media/l41JRsph73VokN6ik/giphy.gif'
        };
    }

    // 17. "đi sửa điện thoại lỡ tay làm nứt màn hình khách"
    if (/nứt màn hình|sửa điện thoại/i.test(text)) {
        return {
            title: 'LÀM NỨT MÀN HÌNH ĐIỆN THOẠI',
            sub: 'TRƯỢT TAY RƠI MÁY NỨT MÀN HÌNH',
            tag: 'SCREEN CRACKED // BROKEN',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fails/fail_phone_crack.gif',
            fallback: 'https://i.giphy.com/media/nZ9OnDVJoEaLPlVRc1/giphy.gif'
        };
    }

    // 18. "đi trông xe sơ suất để mất vé giữ xe của khách"
    if (/mất vé|giữ xe/i.test(text)) {
        return {
            title: 'LÀM MẤT VÉ GIỮ XE',
            sub: 'SƠ SUẤT LÀM RƠI VÉ BÃI XE',
            tag: 'LOST TICKET // CONFUSED',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fails/fail_facepalm.gif',
            fallback: 'https://i.giphy.com/media/XD4qHZpkyUFfq/giphy.gif'
        };
    }

    // 19. "đi dọn kho lỡ làm rơi thùng hàng mới nhập"
    if (/thùng hàng/i.test(text)) {
        return {
            title: 'RƠI VỠ THÙNG HÀNG MỚI NHẬP',
            sub: 'BÊ HÀNG TRƯỢT TAY VỠ NÁT THÙNG HÀNG',
            tag: 'CARGO DROPPED // SMASHED',
            tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
            src: '/assets/work/fails/fail_brick.gif',
            fallback: 'https://i.giphy.com/media/4JJA6OjlJAvGqigskx/giphy.gif'
        };
    }

    // Mặc định tai nạn nổ tung / đổ vỡ / xui xẻo
    return {
        title: 'TAI NẠN LAO ĐỘNG',
        sub: 'SỰ CỐ BẤT NGỜ // WASTED',
        tag: 'FATAL DISASTER // WASTED',
        tagColor: 'text-rose-300 border-rose-500/70 bg-rose-950/90',
        src: '/assets/work/fail.gif',
        fallback: 'https://i.giphy.com/media/3o7aD4pR1HbHJFTBF6/giphy.gif'
    };
}

export default function WorkVisualScene({
    visualState = 'IDLE', // 'IDLE' | 'WORKING' | 'OUT_OF_ENERGY' | 'COOLDOWN' | 'FAIL' | 'SUCCESS'
    cooldownTimeLeft = 0,
    resultData = null,
    currentEnergy = 100,
    maxEnergy = 100
}) {
    // Xác định asset tương ứng với trạng thái và nghề nghiệp
    let currentAsset;
    if (visualState === 'WORKING') {
        currentAsset = {
            title: 'CÀY CUỐC THẦN TỐC',
            sub: 'ĐANG KHỞI CHẠY CA LÀM...',
            tag: 'SYSTEM COMPILING',
            tagColor: 'text-cyan-300 border-cyan-500/50 bg-cyan-950/80',
            src: '/assets/work/working.gif',
            fallback: 'https://i.giphy.com/media/zRkeKuEz07wjjRNY7k/giphy.gif'
        };
    } else if (visualState === 'FAIL') {
        currentAsset = getFailAsset(resultData?.reason);
    } else if (visualState === 'OUT_OF_ENERGY') {
        currentAsset = {
            title: 'CẠN KIỆT THỂ LỰC',
            sub: 'CẦN NGHỈ NGƠI HỒI PHỤC',
            tag: 'SYSTEM EXHAUSTED',
            tagColor: 'text-amber-300 border-amber-500/60 bg-amber-950/90',
            src: '/assets/work/fail.gif',
            fallback: 'https://i.giphy.com/media/3o7aD4pR1HbHJFTBF6/giphy.gif'
        };
    } else if (visualState === 'COOLDOWN' || visualState === 'IDLE') {
        currentAsset = {
            title: 'TRẠM NGHỈ CYBERPUNK',
            sub: 'SẴN SÀNG NHẬN CA',
            tag: 'SIMULATOR STANDBY',
            tagColor: 'text-cyan-300 border-cyan-500/50 bg-cyan-950/80',
            src: '/assets/work/idle.gif',
            fallback: 'https://i.giphy.com/media/zZ93Wx8zrX2XAQVTiy/giphy.gif'
        };
    } else {
        // SUCCESS -> Lấy asset riêng biệt cho đúng 1 trong 22 nghề
        currentAsset = getJobAsset(resultData?.jobName);
    }

    const [imgSrc, setImgSrc] = useState(currentAsset.src);

    useEffect(() => {
        setImgSrc(currentAsset.src);
    }, [currentAsset.src]);

    const isJackpot = visualState === 'SUCCESS' && resultData && (
        (resultData.hasVIP && resultData.hasWorkGlove) ||
        (resultData.hasVIP && resultData.gotOvertime) ||
        (resultData.hasWorkGlove && resultData.gotOvertime)
    );

    // Tính % cooldown (tối đa 60s)
    const cooldownPercent = Math.min(100, Math.max(0, Math.round(((60 - cooldownTimeLeft) / 60) * 100)));

    return (
        <div className={`relative w-full h-52 sm:h-56 rounded-2xl overflow-hidden border transition-all duration-300 flex flex-col justify-between select-none shadow-2xl ${
            isJackpot 
                ? 'shadow-glow-rainbow border-pink-500/80' 
                : visualState === 'FAIL'
                    ? 'border-rose-500/80 shadow-glow-rose animate-shake'
                    : visualState === 'SUCCESS'
                        ? 'border-emerald-400/80 shadow-glow-cyan'
                        : visualState === 'WORKING'
                            ? 'border-cyan-400/80 shadow-glow-cyan'
                            : visualState === 'OUT_OF_ENERGY'
                                ? 'border-amber-500/50'
                                : 'border-white/15'
        }`}>

            {/* ============================================================= */}
            {/* LỚP 1: ẢNH ĐỘNG PIXEL ART CYBERPUNK RIÊNG BIỆT CHO MỖI NGHỀ   */}
            {/* ============================================================= */}
            <img 
                src={imgSrc}
                alt={currentAsset.title}
                onError={() => {
                    if (imgSrc !== currentAsset.fallback) {
                        setImgSrc(currentAsset.fallback);
                    }
                }}
                className="absolute inset-0 w-full h-full object-cover object-center transform scale-105 transition-transform duration-700"
            />

            {/* ============================================================= */}
            {/* LỚP 2: HIỆU ỨNG CRT SCANLINE & BÓNG VIỀN ARCADE VIGNETTE       */}
            {/* ============================================================= */}
            <div className="absolute inset-0 crt-overlay pointer-events-none z-10" />
            <div className="absolute inset-0 cinematic-vignette pointer-events-none z-10" />
            
            {/* Gradient làm tối nhẹ đáy để chữ và số tiền luôn tương phản cực nét */}
            <div className="absolute inset-0 bg-gradient-to-t from-[#080d19]/95 via-[#080d19]/60 to-transparent pointer-events-none z-10" />

            {/* Cơn mưa tiền xu vàng rơi khi SUCCESS */}
            {visualState === 'SUCCESS' && (
                <div className="absolute inset-0 overflow-hidden pointer-events-none z-20">
                    {[12, 28, 50, 72, 88].map((left, idx) => (
                        <span 
                            key={idx}
                            className="absolute text-xl animate-coin-fall"
                            style={{ 
                                left: `${left}%`, 
                                animationDelay: `${idx * 0.22}s`,
                                animationDuration: `${1.5 + (idx % 3) * 0.3}s` 
                            }}
                        >
                            🪙
                        </span>
                    ))}
                </div>
            )}

            {/* ============================================================= */}
            {/* LỚP 3: GÓC TRÊN HUD (CHỈ BÁO CAMERA / TRẠNG THÁI HỆ THỐNG)    */}
            {/* ============================================================= */}
            <div className="relative z-20 p-2.5 flex items-center justify-between">
                {/* Badge Trạng Thái Neon */}
                <div className={`inline-flex items-center space-x-1.5 px-2.5 py-0.5 rounded-full border text-[9px] font-mono font-bold tracking-widest uppercase backdrop-blur-md shadow-md ${currentAsset.tagColor}`}>
                    <span className="w-1.5 h-1.5 rounded-full bg-current animate-ping" />
                    <span>{currentAsset.tag}</span>
                </div>

                {/* Camera Rec Live Feed HUD */}
                <div className="flex items-center space-x-1 px-2 py-0.5 rounded-full bg-black/60 border border-white/10 text-[9px] font-mono text-slate-300 backdrop-blur-sm">
                    <Radio className="w-2.5 h-2.5 text-rose-500 animate-pulse" />
                    <span>CAM_01 • LIVE</span>
                </div>
            </div>

            {/* ============================================================= */}
            {/* LỚP 4: NỬA DƯỚI BẢNG HUD KÍNH MỜ (GLASSMORPHISM THÔNG SỐ)     */}
            {/* ============================================================= */}
            <div className="relative z-20 p-3 pt-1 text-center flex flex-col items-center justify-center">

                {/* 1. TRẠNG THÁI IDLE */}
                {visualState === 'IDLE' && (
                    <div className="space-y-1 animate-in fade-in duration-200">
                        <div className="text-xs text-slate-200 font-medium drop-shadow-sm">
                            Buồng mô phỏng 22 nghề nghiệp sẵn sàng. Hãy bấm bắt đầu ca làm!
                        </div>
                        <div className="inline-flex items-center space-x-2 px-3 py-1 rounded-full bg-black/60 border border-white/10 text-[10px] font-mono text-slate-300 backdrop-blur-md">
                            <span className="flex items-center text-cyan-400">
                                <Zap className="w-3 h-3 mr-1" /> Tiêu hao: <strong className="ml-1 text-cyan-300">15⚡</strong>
                            </span>
                            <span className="text-slate-600">•</span>
                            <span className="flex items-center text-emerald-300">
                                Thể lực: <strong className="ml-1 text-emerald-300">{currentEnergy}/{maxEnergy}⚡</strong>
                            </span>
                        </div>
                    </div>
                )}

                {/* 2. TRẠNG THÁI WORKING */}
                {visualState === 'WORKING' && (
                    <div className="space-y-1.5 animate-in zoom-in-95 duration-150">
                        <div className="flex items-center justify-center space-x-2">
                            <span className="w-2 h-2 rounded-full bg-cyan-400 animate-ping" />
                            <span className="font-orbitron font-extrabold text-xs text-cyan-300 uppercase tracking-wider drop-shadow-md">
                                ĐANG CÀY CUỐC THẦN TỐC...
                            </span>
                        </div>
                        <div className="w-44 h-1.5 bg-black/80 rounded-full overflow-hidden border border-cyan-500/40 mx-auto">
                            <div className="h-full bg-gradient-to-r from-cyan-500 to-purple-500 animate-pulse w-full" />
                        </div>
                    </div>
                )}

                {/* 3. TRẠNG THÁI COOLDOWN */}
                {visualState === 'COOLDOWN' && (
                    <div className="space-y-1.5 w-full max-w-[280px] animate-in fade-in duration-200">
                        <div className="flex items-center justify-between text-[11px] font-mono text-slate-200">
                            <span className="flex items-center text-cyan-400 font-bold">
                                <Clock className="w-3.5 h-3.5 mr-1" /> Nghỉ giữa ca:
                            </span>
                            <span className="font-orbitron font-bold text-slate-100 bg-black/60 px-2 py-0.5 rounded border border-white/10">
                                00:{String(cooldownTimeLeft).padStart(2, '0')}
                            </span>
                        </div>
                        <div className="w-full h-2 bg-black/80 rounded-full overflow-hidden border border-white/15">
                            <div 
                                className="h-full bg-gradient-to-r from-blue-500 to-cyan-400 transition-all duration-1000"
                                style={{ width: `${cooldownPercent}%` }}
                            />
                        </div>
                    </div>
                )}

                {/* 4. TRẠNG THÁI OUT_OF_ENERGY */}
                {visualState === 'OUT_OF_ENERGY' && (
                    <div className="space-y-1 animate-in fade-in duration-200">
                        <div className="text-xs font-bold text-amber-300 flex items-center justify-center space-x-1">
                            <BatteryLow className="w-4 h-4 text-amber-400" />
                            <span>KHÔNG ĐỦ 15 THỂ LỰC</span>
                        </div>
                        <p className="text-[11px] text-slate-300 drop-shadow-sm">
                            Thể lực hiện tại ({currentEnergy}/{maxEnergy}) quá thấp. Hãy chờ tự động hồi phục!
                        </p>
                    </div>
                )}

                {/* 5. TRẠNG THÁI FAIL (TAI NẠN / MẤT TIỀN) */}
                {visualState === 'FAIL' && resultData && (
                    <div className="space-y-1 animate-in zoom-in-95 duration-200">
                        <div className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-rose-950/90 border border-rose-500/60 text-rose-300 text-[10px] font-mono font-bold tracking-wider mb-0.5 shadow-md">
                            ⚠️ {currentAsset.title}
                        </div>
                        <div className="text-xs text-rose-200 font-medium max-w-[320px] leading-tight line-clamp-2 drop-shadow-sm">
                            Bạn {resultData.reason}.
                        </div>
                        <div className="flex items-center justify-center space-x-1 font-orbitron font-extrabold text-xl text-rose-400 drop-shadow-[0_0_12px_rgba(244,63,94,0.8)]">
                            <span>-{resultData.lostMoney?.toLocaleString('vi-VN')}</span>
                            <span className="text-xs font-mono font-semibold">XU</span>
                        </div>
                        <div className="text-[10px] text-slate-400 font-mono">
                            Số dư còn: {resultData.newBalance?.toLocaleString('vi-VN')} Xu
                        </div>
                    </div>
                )}

                {/* 6. TRẠNG THÁI SUCCESS (THÀNH CÔNG / NHẬN LƯƠNG) */}
                {visualState === 'SUCCESS' && resultData && (
                    <div className="space-y-1 animate-in zoom-in-95 duration-200">
                        {isJackpot && (
                            <div className="px-2.5 py-0.5 rounded-full bg-gradient-to-r from-pink-500 via-amber-400 to-cyan-400 text-slate-950 font-orbitron font-black text-[10px] shadow-lg animate-pulse inline-block mb-0.5">
                                ✨ JACKPOT ĐA BUFF ✨
                            </div>
                        )}

                        {/* Tag Tên Nghề Nghiệp Neon Viền Kính Mờ */}
                        <div className="inline-flex items-center px-3 py-0.5 rounded-full bg-slate-950/80 border border-cyan-500/40 text-xs font-mono font-bold text-cyan-300 tracking-wide shadow-md backdrop-blur-md">
                            💼 {resultData.jobName?.toUpperCase()}
                        </div>

                        {/* Tiền Lương Nhảy Số Phát Quang Sáng Rực */}
                        <div className="flex items-center justify-center space-x-1.5">
                            <Coins className="w-5 h-5 text-amber-400 animate-bounce" />
                            <span className="font-orbitron font-black text-2xl text-emerald-300 drop-shadow-[0_0_16px_rgba(16,185,129,0.9)]">
                                +{resultData.salary?.toLocaleString('vi-VN')}
                            </span>
                            <span className="text-xs font-mono font-bold text-emerald-400">XU</span>
                        </div>

                        {/* Hàng Badges Thưởng Chuẩn UI Game Mobile */}
                        <div className="flex items-center justify-center flex-wrap gap-1.5 pt-0.5">
                            <span className="px-2 py-0.5 rounded-md bg-black/60 border border-white/15 text-[9px] font-mono text-slate-300 backdrop-blur-sm">
                                Gốc: {resultData.baseSalary?.toLocaleString('vi-VN')}
                            </span>

                            {resultData.hasVIP && (
                                <span className="px-2 py-0.5 rounded-md bg-amber-500/25 border border-amber-500/50 text-[9px] font-bold text-amber-300 flex items-center shadow-sm backdrop-blur-sm">
                                    <Crown className="w-2.5 h-2.5 mr-0.5" /> VIP (+50%)
                                </span>
                            )}

                            {resultData.hasWorkGlove && (
                                <span className="px-2 py-0.5 rounded-md bg-cyan-500/25 border border-cyan-400/50 text-[9px] font-bold text-cyan-300 flex items-center shadow-sm backdrop-blur-sm">
                                    🧤 GĂNG (+{resultData.gloveBonusPercent}%)
                                </span>
                            )}

                            {resultData.gotOvertime && (
                                <span className="px-2 py-0.5 rounded-md bg-rose-500/25 border border-rose-400/50 text-[9px] font-bold text-rose-300 flex items-center shadow-sm animate-pulse backdrop-blur-sm">
                                    <Flame className="w-2.5 h-2.5 mr-0.5" /> TĂNG CA (+{resultData.overtimeBonus?.toLocaleString('vi-VN')})
                                </span>
                            )}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
