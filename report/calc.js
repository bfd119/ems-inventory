// =====================================================
// 医薬品管理状況報告書 ― 数の計算
//
// 台帳（stocks / transactions）を「読むだけ」で、報告書の
//   前月在庫数・入庫数・使用数・廃棄数・在庫数
// を計算する。台帳には一切書き込まない。
//
// 決めごと（2026-11 に担当者と決めたもの）
//   ・在庫数／前月在庫数は「期限内の物だけ」数える。
//     月末日の時点で期限が切れていない物（期限が月末日以降、または期限なし）。
//     期限が月末日の物は、その月は在庫に数え、翌月の報告で廃棄に入れる。
//   ・入庫数 = その月の「購入した」「もらった」
//   ・使用数 = その月の「使った」「あげた」
//   ・廃棄数 = その月に期限が切れた数（報告書・Excel の中だけの廃棄。台帳は変えない）
//   ・前の月までに期限が切れていた物は未計上（後で処分の記録をしても二重に引かない）
//   ・月の区切りは日本時間
//
// 月末時点の在庫は「今の在庫 − 月末より後の入庫 ＋ 月末より後の出庫」で巻き戻して出す。
// （在庫調整 adjust_stock は履歴に残らないため、月末より後に在庫調整があると
//   ずれる。そのときは「前月＋入庫−使用−廃棄」と在庫数が合わなくなり、画面で知らせる）
//
// ブラウザ（window.MedReportCalc）と Node（require）の両方で使える。
// =====================================================
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.MedReportCalc = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    // 表の初期の行。表の名前とシステムの用品（items.id）の対応。
    // 画面で医薬品名をダブルクリックして変えると、system_settings に保存した方が優先される。
    const DEFAULT_ROWS = [
        { id: 'adrenaline', label: 'アドレナリン', itemIds: [263], manual: false },
        { id: 'glucose', label: 'ブドウ糖', itemIds: [264], manual: false },
        { id: 'ringer', label: '乳酸リンゲル液（500ml）', itemIds: [405], manual: false }, // ソルラクト
        { id: 'alcohol', label: 'アルコール', itemIds: [370], manual: false }, // 消毒用エタノール（手指・資機材用）
        { id: 'purelox', label: 'ピューラックス', itemIds: [372], manual: false } // 次亜塩素酸Na
    ];

    // まとめて出力する範囲。head の署所を選んでいるときに members をまとめて出せる。
    // office は「署所名」の初期値に使う（例: 三次消防署 三和出張所）。
    // id は departments テーブルの id。
    const REPORT_GROUPS = [
        { head: 2, members: [2, 3, 4, 5, 6, 7], office: '三次消防署' },
        { head: 8, members: [8, 9, 10], office: '庄原消防署' },
        { head: 11, members: [11], office: '東城消防署' }
    ];

    // 確認項目の数（様式の 1〜9）
    const CHECK_COUNT = 9;

    const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

    function pad2(n) { return String(n).padStart(2, '0'); }

    // 'YYYY-MM' の月の範囲（日本時間）
    function monthBounds(ym) {
        const [y, m] = ym.split('-').map(Number);
        const startMs = Date.UTC(y, m - 1, 1) - JST_OFFSET_MS;
        const endMs = Date.UTC(y, m, 1) - JST_OFFSET_MS;
        const last = new Date(Date.UTC(y, m, 0));
        const prevLast = new Date(Date.UTC(y, m - 1, 0));
        const iso = d => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
        return { startMs, endMs, lastDay: iso(last), prevLastDay: iso(prevLast), month: m, year: y };
    }

    function prevYm(ym) {
        const [y, m] = ym.split('-').map(Number);
        return m === 1 ? `${y - 1}-12` : `${y}-${pad2(m - 1)}`;
    }

    // 記録の時刻（UTC の ISO 文字列）を日本時間の 'YYYY-MM-DD' にする
    function jstDate(ts) {
        const d = new Date(new Date(ts).getTime() + JST_OFFSET_MS);
        return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
    }

    // 期限が day の時点で切れていないか（期限なしは常に期限内）
    function inDate(expiry, day) { return !expiry || expiry >= day; }

    const isIn = type => String(type).startsWith('IN');

    // アプリ内の形（departmentId…）とバックアップ JSON の形（department_id…）の両方を受ける
    function normTx(t) {
        return {
            dept: +(t.departmentId ?? t.department_id),
            item: +(t.itemId ?? t.item_id),
            exp: (t.expiryDate ?? t.expiry_date) || null,
            ts: t.timestamp,
            ms: new Date(t.timestamp).getTime(),
            type: t.type,
            qty: +t.quantity,
            remarks: t.remarks || ''
        };
    }
    function normStock(s) {
        return {
            dept: +(s.departmentId ?? s.department_id),
            item: +(s.itemId ?? s.item_id),
            exp: (s.expiryDate ?? s.expiry_date) || null,
            qty: +s.quantity
        };
    }

    const TYPE_LABEL = {
        IN_BUY: '購入した', IN_GET: 'もらった', IN: '入庫', IN_RETURN: '返戻',
        OUT_USE: '使った', OUT_GIVE: 'あげた', OUT: '出庫', OUT_ADJUST: '調整'
    };
    const DEFAULT_REMARKS = ['購入した', '使った（廃棄した）', ''];

    // 明細に出す「何をしたか」の文言
    function describeTx(t) {
        const label = TYPE_LABEL[t.type] || t.type;
        const r = (t.remarks || '').trim();
        let m;
        if (t.type === 'IN_GET' && (m = r.match(/^(.+)からもらった$/))) return `もらった（${m[1]}から）`;
        if (t.type === 'OUT_GIVE' && (m = r.match(/^(.+)にあげた$/))) return `あげた（${m[1]}へ）`;
        if (DEFAULT_REMARKS.includes(r)) return label;
        return `${label}（${r}）`;
    }

    function txDetail(t) {
        return { date: jstDate(t.ts), what: describeTx(t), qty: t.qty, exp: t.exp, type: t.type };
    }

    // 1行分（1つの署所 × 表の1行）を計算する。
    //   stocks: 今の在庫（全署所分でもよい）
    //   txs   : 対象月の初日（日本時間）以降の記録（それより前が混ざっていても無視する）
    function computeRow(row, deptId, ym, stocks, txs) {
        const b = monthBounds(ym);
        const items = new Set((row.itemIds || []).map(Number));
        const lots = new Map();
        const lot = exp => {
            const key = exp || '';
            if (!lots.has(key)) lots.set(key, { exp: exp || null, now: 0, atStart: 0, atEnd: 0, txs: [] });
            return lots.get(key);
        };

        for (const raw of stocks) {
            const s = normStock(raw);
            if (s.dept === deptId && items.has(s.item)) lot(s.exp).now += s.qty;
        }
        const monthTxs = [];
        const afterStart = [];
        for (const raw of txs) {
            const t = normTx(raw);
            if (t.dept !== deptId || !items.has(t.item) || !(t.ms >= b.startMs)) continue;
            afterStart.push(t);
            if (t.ms < b.endMs) monthTxs.push(t);
        }
        for (const l of lots.values()) { l.atStart = l.now; l.atEnd = l.now; }
        for (const t of afterStart) {
            const l = lot(t.exp);
            const signed = isIn(t.type) ? t.qty : -t.qty;
            l.atStart -= signed; // 月初まで巻き戻す
            if (t.ms >= b.endMs) l.atEnd -= signed; // 月末まで巻き戻す
        }
        monthTxs.sort((a, c) => a.ms - c.ms);

        const status = exp => inDate(exp, b.lastDay) ? 'valid'
            : inDate(exp, b.prevLastDay) ? 'expiring' : 'old';

        const d = { prevLots: [], stockLots: [], inTx: [], useTx: [], dispLots: [], afterExpiry: [], ignored: [], expiredLeft: [] };
        let prev = 0, stock = 0, inQty = 0, use = 0, disp = 0;
        const expiringIn = new Map(), expiringOutBefore = new Map();

        for (const t of monthTxs) {
            const st = status(t.exp);
            if (st === 'old') { d.ignored.push(txDetail(t)); continue; }
            if (isIn(t.type)) {
                inQty += t.qty;
                d.inTx.push(txDetail(t));
                if (st === 'expiring') expiringIn.set(t.exp, (expiringIn.get(t.exp) || 0) + t.qty);
            } else if (st === 'expiring' && jstDate(t.ts) > t.exp) {
                // 期限が切れた後の処分。廃棄数（期限切れの数）に含まれるので別に数えない
                d.afterExpiry.push(txDetail(t));
            } else {
                use += t.qty;
                d.useTx.push(txDetail(t));
                if (st === 'expiring') expiringOutBefore.set(t.exp, (expiringOutBefore.get(t.exp) || 0) + t.qty);
            }
        }

        const sorted = [...lots.values()].sort((a, c) => String(a.exp || '9999').localeCompare(String(c.exp || '9999')));
        for (const l of sorted) {
            const st = status(l.exp);
            if (st !== 'old' && l.atStart !== 0) { prev += l.atStart; d.prevLots.push({ exp: l.exp, qty: l.atStart }); }
            if (st === 'valid' && l.atEnd !== 0) { stock += l.atEnd; d.stockLots.push({ exp: l.exp, qty: l.atEnd }); }
            if (st === 'expiring') {
                const q = Math.max(0, l.atStart + (expiringIn.get(l.exp) || 0) - (expiringOutBefore.get(l.exp) || 0));
                if (q > 0) { disp += q; d.dispLots.push({ exp: l.exp, qty: q, leftInLedger: Math.max(0, l.atEnd) }); }
            }
            if (st !== 'valid' && l.atEnd > 0) d.expiredLeft.push({ exp: l.exp, qty: l.atEnd });
        }

        const values = [prev, inQty, use, disp, stock];
        return { values, diff: prev + inQty - use - disp - stock, details: d };
    }

    // 署所の「署所名」の初期値
    function defaultStationName(dept) {
        const g = REPORT_GROUPS.find(x => x.members.includes(dept.id));
        if (!g) return dept.fullName || dept.name;
        if (g.head === dept.id) return g.office;
        return `${g.office} ${dept.fullName || dept.name}`;
    }

    function groupOf(deptId) { return REPORT_GROUPS.find(g => g.members.includes(deptId)) || null; }
    function groupHeadedBy(deptId) { return REPORT_GROUPS.find(g => g.head === deptId) || null; }

    // 出張所か（三次・庄原の本署、単独の東城は false）。「入力しました」のチェックを付ける対象
    function isBranch(deptId) {
        const g = groupOf(deptId);
        return !!g && g.head !== deptId;
    }
    // 本署の管内の出張所（本署自身は含まない）。三次→作木・吉舎・三和・口和・甲奴、庄原→西城・高野
    function branchesOf(headId) {
        const g = groupHeadedBy(headId);
        return g ? g.members.filter(id => id !== headId) : [];
    }

    return {
        DEFAULT_ROWS, REPORT_GROUPS, CHECK_COUNT,
        monthBounds, prevYm, jstDate, inDate, computeRow, describeTx,
        defaultStationName, groupOf, groupHeadedBy, isBranch, branchesOf
    };
});
