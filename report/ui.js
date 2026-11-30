// =====================================================
// 医薬品管理状況報告書 ― 画面
//
// ダッシュボードの「医薬品管理状況報告書」ボタンから開く。
// Excel の様式と同じ見た目の表で数を確かめ、Excel に出力する。
//
//   ・数字にマウスを乗せると明細（スマホはタップ）
//   ・数字をダブルクリックで手直し（Excel にだけ反映。台帳は変えない）
//   ・医薬品名をダブルクリックで、その行で数える用品を選ぶ（全署所共通の設定）
//   ・適・否はクリックで赤丸が移る
//   ・三次・庄原を選んでいるときは、管内の署所をまとめて出力できる
//   ・出張所（作木・吉舎・三和・口和・甲奴・西城・高野）は、その月の入力が済んだら
//     「入力を済ませました」にチェックする。三次・庄原の本署は管内の入力状況を見られる
//
// 台帳（stocks / transactions / items）には一切書き込まない。
// 保存するのは system_settings だけ（既存の update_settings 関数を使う）:
//   medicine_report_rows            … 表の行と用品の対応（全署所共通）
//   medicine_report_dept_<署所id>    … 署所名・取扱責任者
//   medicine_report_<署所id>_<年-月> … その月の赤丸・手直し・出力した数
//   medicine_report_done_<署所id>_<年-月> … 出張所の「その月の入力を済ませました」
//        値は { done, at }（済みか・時刻だけ。氏名は入れない）。
//        上の報告書データに入れないのは、本署が同じ署所の表を開いて保存したときに
//        出張所のチェックを上書きして消してしまわないため。
//
// app.js の後に読み込むこと（db, DEPARTMENTS, ITEMS, CATEGORIES, state, esc,
// showScreen, showLoading, showDashboard, uniqueItems を使う）。
// =====================================================
(function () {
    'use strict';
    const Calc = window.MedReportCalc;
    const Xlsx = window.MedReportXlsx;
    if (!Calc || !Xlsx) {
        console.error('報告書の部品（report/calc.js, report/xlsx.js）が読み込めていません');
        return;
    }

    const KEY_ROWS = 'medicine_report_rows';
    const keyDept = id => `medicine_report_dept_${id}`;
    const keyReport = (id, ym) => `medicine_report_${id}_${ym}`;
    const keyDone = (id, ym) => `medicine_report_done_${id}_${ym}`;
    const TEMPLATE_URL = 'report/template.xlsx';
    const CHECK_TEXTS = [
        '取扱責任者は置かれているか。',
        '施錠可能な保管庫などに保管し、施錠されているか。',
        '保管庫の鍵は、取扱責任者が管理しているか。',
        '医薬品は適切な温度管理がされているか。',
        'アドレナリンは他の医薬品とは別に保管されているか。',
        '保管出納記録は医薬品毎に記録されているか。',
        'アドレナリンは、薬剤投与認定救命士の勤務日のみ救急車へ積載しているか。',
        '期限切れ薬剤の廃棄は適切か。',
        '保管出納記録の在庫数量と実在庫数は合致するか。'
    ];
    const HEADERS = ['前月在庫数', '入庫数', '使用数', '廃棄数', '在庫数'];
    const canHover = window.matchMedia ? window.matchMedia('(hover: hover)').matches : true;

    const R = {
        own: null, // ダッシュボードで選んでいる署所
        members: [], // この画面で見られる署所（自分だけ、または管内）
        view: null, // 表示している署所
        ym: null,
        rows: [],
        deptCfg: {},
        reports: {},
        done: {}, // 出張所の「入力を済ませました」（キー → { done, at }）
        doneBusy: false,
        stocks: [],
        txs: [],
        results: {},
        template: null,
        timers: {},
        editing: false,
        tipCell: null,
        tipSticky: false,
        map: null,
        loadSeq: 0
    };

    const $$ = id => document.getElementById(id);
    const h = v => esc(v);
    const pad2 = n => String(n).padStart(2, '0');
    const deptOf = id => DEPARTMENTS.find(d => d.id === id) || { id, name: `署所${id}`, fullName: '' };
    const monthOf = ym => Number(ym.split('-')[1]);
    const todayJst = () => Calc.jstDate(new Date().toISOString());
    const fmtYmd = s => (s ? s.replace(/-/g, '/') : '期限なし');
    const fmtMd = s => { const [, m, d] = s.split('-').map(Number); return `${m}/${d}`; };
    // 記録した時刻（ISO）を日本時間の「12/1 9:30」にする
    const fmtAt = iso => {
        const t = new Date(iso).getTime();
        if (!Number.isFinite(t)) return '';
        const d = new Date(t + 9 * 60 * 60 * 1000);
        return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${d.getUTCHours()}:${pad2(d.getUTCMinutes())}`;
    };
    const sumQty = list => list.reduce((a, x) => a + x.qty, 0);
    const icon = name => `<span class="material-symbols-outlined" aria-hidden="true">${name}</span>`;

    // ---------- 初期化 ----------
    function init() {
        if (typeof el === 'undefined' || !el.screens) { setTimeout(init, 50); return; }
        el.screens.medicineReport = $$('medicine-report');
        $$('open-medicine-report').addEventListener('click', open);
        $$('back-from-medicine-report').addEventListener('click', () => { hideTip(); closeDialog(); showDashboard(); });
        const root = $$('mr-root');
        root.addEventListener('click', onClick);
        root.addEventListener('dblclick', onDblClick);
        root.addEventListener('change', onChange);
        root.addEventListener('input', onInput);
        root.addEventListener('mouseover', onOver);
        root.addEventListener('mouseout', onOut);
        document.addEventListener('click', e => {
            if (R.tipSticky && !e.target.closest('#mr-tip') && !e.target.closest('.mr-num, .mr-name')) hideTip();
        });
        document.addEventListener('keydown', e => {
            if (e.key !== 'Escape') return;
            if ($$('mr-dialog-bg')) closeDialog(); else hideTip();
        });
        window.addEventListener('scroll', () => { if (!R.tipSticky) hideTip(); }, true);
    }

    // ダッシュボードを開くたびに app.js から呼ばれる。対象の署所だけボタンを出す。
    function onDashboard(d) {
        const btn = $$('open-medicine-report');
        if (!btn) return;
        const g = d && Calc.groupOf(d.id);
        btn.hidden = !g;
        if (!g) return;
        const head = Calc.groupHeadedBy(d.id);
        $$('mr-entry-sub').textContent = head && head.members.length > 1
            ? `月例報告を確認して Excel で出力（管内${head.members.length}署所をまとめて出力できます）`
            : '月例報告を確認して Excel で出力';
        showEntryStatus(d.id);
    }

    // ボタンの下に、その月の入力状況を一言出す（出張所は自分の分、本署は管内の出張所の分）。
    // 読み込めなくてもボタンの働きには関係しないので、失敗したら何も出さない。
    let entrySeq = 0;
    async function showEntryStatus(deptId) {
        const box = $$('mr-entry-status');
        if (!box) return;
        const seq = ++entrySeq;
        box.hidden = true;
        const own = Calc.isBranch(deptId);
        const ids = own ? [deptId] : Calc.branchesOf(deptId);
        if (!ids.length) return;
        const ym = defaultYm();
        try {
            const { data, error } = await db.from('system_settings').select('key,value').in('key', ids.map(id => keyDone(id, ym)));
            if (error) throw error;
            if (seq !== entrySeq) return; // 読んでいる間に別の署所のダッシュボードに替わった
            const done = new Set(data.filter(s => s.value && s.value.done === true).map(s => s.key));
            const rest = ids.filter(id => !done.has(keyDone(id, ym)));
            const m = monthOf(ym);
            box.className = 'mr-entry-status ' + (rest.length ? 'no' : 'ok');
            box.textContent = own
                ? (rest.length ? `${m}月分：まだ「入力を済ませました」になっていません` : `${m}月分：入力済みにしてあります`)
                : (rest.length
                    ? `${m}月分の入力 ${ids.length - rest.length}/${ids.length} 済み（未：${rest.map(id => deptOf(id).name).join('・')}）`
                    : `${m}月分の入力：管内${ids.length}出張所すべて済み`);
            box.hidden = false;
        } catch (e) {
            console.warn('入力状況を読み込めませんでした', e);
        }
    }

    function defaultYm() {
        const [y, m, d] = todayJst().split('-').map(Number);
        const cur = `${y}-${pad2(m)}`;
        return d >= 20 ? cur : Calc.prevYm(cur); // 20日を過ぎたら今月分、それまでは前月分
    }

    async function open() {
        R.own = state.deptId;
        const head = Calc.groupHeadedBy(R.own);
        R.members = head && head.members.length > 1 ? head.members.slice() : [R.own];
        R.view = R.own;
        R.ym = defaultYm();
        $$('mr-root').innerHTML = '';
        showScreen('medicineReport');
        window.scrollTo(0, 0);
        await reload();
    }

    // ---------- 読み込み ----------
    async function fetchPaged(make) {
        let all = [];
        for (let off = 0; ; off += 1000) {
            const { data, error } = await make().range(off, off + 999);
            if (error) throw error;
            all = all.concat(data);
            if (data.length < 1000) break;
        }
        return all;
    }

    async function reload() {
        const seq = ++R.loadSeq;
        showLoading(true);
        try {
            const ids = R.members;
            const ym = R.ym;
            const prev = Calc.prevYm(ym);
            const fromIso = new Date(Calc.monthBounds(ym).startMs).toISOString();
            const branchIds = ids.filter(id => Calc.isBranch(id));
            const keys = [KEY_ROWS, ...ids.map(keyDept), ...ids.map(id => keyReport(id, ym)), ...ids.map(id => keyReport(id, prev)),
                ...branchIds.map(id => keyDone(id, ym))];
            const [stocks, txs, settings] = await Promise.all([
                fetchPaged(() => db.from('stocks').select('department_id,item_id,expiry_date,quantity').in('department_id', ids).order('id')),
                fetchPaged(() => db.from('transactions').select('department_id,item_id,expiry_date,quantity,type,timestamp,remarks')
                    .in('department_id', ids).gte('timestamp', fromIso).order('id')),
                db.from('system_settings').select('key,value').in('key', keys).then(({ data, error }) => { if (error) throw error; return data; })
            ]);
            if (seq !== R.loadSeq) return; // 途中で月を変えた
            const got = new Map(settings.map(s => [s.key, s.value]));
            R.stocks = stocks;
            R.txs = txs;
            R.rows = validRows(got.get(KEY_ROWS)) || Calc.DEFAULT_ROWS.map(r => ({ ...r, itemIds: r.itemIds.slice() }));
            R.deptCfg = {};
            R.reports = {};
            R.done = {};
            for (const id of branchIds) R.done[keyDone(id, ym)] = got.get(keyDone(id, ym)) || null;
            for (const id of ids) {
                R.deptCfg[id] = { ...(got.get(keyDept(id)) || {}) };
                R.reports[keyReport(id, ym)] = got.get(keyReport(id, ym)) || {};
                R.reports[keyReport(id, prev)] = got.get(keyReport(id, prev)) || null;
            }
            computeAll();
            renderAll();
        } catch (e) {
            console.error(e);
            $$('mr-root').innerHTML = `<div class="mr-notice danger">${icon('error')}<div>データを読み込めませんでした。通信を確かめて、もう一度開いてください。<br><small>${h(e.message || e)}</small></div></div>`;
        } finally {
            if (seq === R.loadSeq) showLoading(false);
        }
    }

    function validRows(v) {
        const rows = v && Array.isArray(v.rows) ? v.rows : null;
        if (!rows || !rows.length) return null;
        return rows.filter(r => r && r.id && typeof r.label === 'string').map(r => ({
            id: String(r.id), label: r.label, manual: !!r.manual,
            itemIds: Array.isArray(r.itemIds) ? r.itemIds.map(Number).filter(Number.isFinite) : []
        }));
    }

    // ---------- 計算 ----------
    const rep = id => {
        const k = keyReport(id, R.ym);
        if (!R.reports[k]) R.reports[k] = {};
        return R.reports[k];
    };
    const prevRep = id => R.reports[keyReport(id, Calc.prevYm(R.ym))] || null;
    const getChecks = id => {
        const c = rep(id).checks;
        return Array.from({ length: Calc.CHECK_COUNT }, (_, i) => !(Array.isArray(c) && c[i] === false));
    };
    const prevOutput = (id, row) => {
        const v = prevRep(id)?.output?.values?.[row.id];
        return Array.isArray(v) ? v.map(Number) : null;
    };

    function computeAll() {
        R.results = {};
        for (const id of R.members) {
            R.results[id] = R.rows.map(row => {
                if (row.manual) {
                    const p = prevOutput(id, row);
                    return { manual: true, values: [p ? p[4] || 0 : 0, 0, 0, 0, null], details: null };
                }
                return Calc.computeRow(row, id, R.ym, R.stocks, R.txs);
            });
        }
    }

    const overridesOf = (id, row) => (rep(id).overrides || {})[row.id] || {};

    // 画面と Excel に出す数（手直しを反映したもの）
    function shown(id, ri) {
        const row = R.rows[ri];
        const res = R.results[id][ri];
        const ov = overridesOf(id, row);
        const v = [0, 1, 2, 3, 4].map(k => (ov[k] ? Number(ov[k].v) : res.values[k]));
        if (res.manual && !ov[4]) v[4] = v[0] + v[1] - v[2] - v[3];
        return v;
    }

    // 手直しする前の数（手入力の行の在庫数は式で出す）
    function baseValue(id, ri, k) {
        const res = R.results[id][ri];
        if (res.manual && k === 4) { const v = shown(id, ri); return v[0] + v[1] - v[2] - v[3]; }
        return res.values[k];
    }

    function setValue(id, ri, k, n) {
        const row = R.rows[ri];
        const r = rep(id);
        r.overrides = r.overrides || {};
        const ov = r.overrides[row.id] = r.overrides[row.id] || {};
        delete ov[k];
        const base = baseValue(id, ri, k);
        if (n !== base) ov[k] = { v: n, calc: base };
        if (!Object.keys(ov).length) delete r.overrides[row.id];
        saveReport(id);
    }

    function issues(id) {
        const out = { expired: [], disposed: [], diff: [], edited: false, changed: [], prevMismatch: [] };
        R.rows.forEach((row, ri) => {
            const res = R.results[id][ri];
            const v = shown(id, ri);
            if (v[0] + v[1] - v[2] - v[3] !== v[4]) out.diff.push(row.label);
            const ov = overridesOf(id, row);
            if (Object.keys(ov).length) {
                out.edited = true;
                if (!res.manual && Object.keys(ov).some(k => ov[k].calc !== res.values[k])) out.changed.push(row.label);
            }
            if (res.details) {
                const left = sumQty(res.details.expiredLeft);
                if (left) out.expired.push({ label: row.label, qty: left });
                res.details.dispLots.forEach(l => out.disposed.push({ label: row.label, exp: l.exp, qty: l.qty }));
            }
            const p = prevOutput(id, row);
            if (p && !res.manual && p[4] !== v[0]) out.prevMismatch.push({ ri, label: row.label, was: p[4], now: v[0] });
        });
        return out;
    }

    // ---------- 出張所の「入力を済ませました」 ----------
    const doneOf = id => {
        const v = R.done[keyDone(id, R.ym)];
        return { done: !!(v && v.done === true), at: (v && v.at) || null };
    };

    // チェックを付ける・外す。押したらすぐ保存する（書き換えは別キーなので、報告書の手直しとは競合しない）
    async function setDone(id, on) {
        if (!Calc.isBranch(id)) return;
        if (R.doneBusy) { renderAll(); return; } // 保存中の押し直しは無視して、画面を実際の状態に戻す
        const ym = R.ym;
        const key = keyDone(id, ym);
        const prev = R.done[key] || null;
        const val = { done: !!on, at: new Date().toISOString() };
        R.done[key] = val;
        R.doneBusy = true;
        renderAll();
        setSaveState('saving');
        try {
            await saveSetting(key, val);
            setSaveState('saved');
        } catch (e) {
            console.error(e);
            if (R.ym === ym && R.done[key] === val) { R.done[key] = prev; renderAll(); }
            setSaveState('error');
        } finally {
            R.doneBusy = false;
        }
    }

    // 本署の画面で、出張所が後からチェックした分を読み直す（ほかの数は読み直さない）
    async function refreshDone() {
        const ym = R.ym;
        const ids = R.members.filter(id => Calc.isBranch(id));
        if (!ids.length) return;
        try {
            const { data, error } = await db.from('system_settings').select('key,value').in('key', ids.map(id => keyDone(id, ym)));
            if (error) throw error;
            if (R.ym !== ym) return; // 読んでいる間に月を変えた
            const got = new Map(data.map(s => [s.key, s.value]));
            for (const id of ids) R.done[keyDone(id, ym)] = got.get(keyDone(id, ym)) || null;
            if (!R.editing) renderAll();
        } catch (e) {
            console.error(e);
            alert('入力状況を読み込めませんでした。通信を確かめて、もう一度押してください。');
        }
    }

    // ---------- 保存（system_settings） ----------
    async function saveSetting(key, value) {
        const { error } = await db.rpc('update_settings', { p_key: key, p_value: value });
        if (error) throw error;
    }

    function setSaveState(s) {
        const box = $$('mr-save');
        if (!box) return;
        box.className = 'mr-save ' + s;
        box.textContent = s === 'saving' ? '保存中…' : s === 'saved' ? '保存しました' : s === 'error' ? '保存できませんでした（通信を確かめてください）' : '';
    }

    function scheduleSave(key, getValue, delay = 700) {
        clearTimeout(R.timers[key]);
        setSaveState('saving');
        R.timers[key] = setTimeout(async () => {
            delete R.timers[key];
            try { await saveSetting(key, getValue()); setSaveState('saved'); }
            catch (e) { console.error(e); setSaveState('error'); }
        }, delay);
    }

    function saveReport(id, delay) {
        const obj = rep(id);
        scheduleSave(keyReport(id, R.ym), () => ({ ...obj, updated_at: new Date().toISOString() }), delay);
    }
    function saveDept(id) {
        const cfg = R.deptCfg[id];
        scheduleSave(keyDept(id), () => ({ ...cfg, updated_at: new Date().toISOString() }));
    }
    async function saveRows() {
        setSaveState('saving');
        try {
            await saveSetting(KEY_ROWS, { rows: R.rows, updated_at: new Date().toISOString() });
            setSaveState('saved');
        } catch (e) {
            console.error(e);
            setSaveState('error');
        }
    }

    // ---------- 描画 ----------
    function renderAll() {
        hideTip();
        $$('mr-root').innerHTML = toolbarHtml() + `<div id="mr-notices">${noticesHtml()}</div>`
            + `<div class="mr-paper-wrap">${paperHtml()}</div>` + helpHtml();
    }

    function monthOptions() {
        const list = [];
        let ym = todayJst().slice(0, 7);
        for (let i = 0; i < 15; i++) { list.push(ym); ym = Calc.prevYm(ym); }
        if (!list.includes(R.ym)) list.push(R.ym);
        return list.map(ym => {
            const [y, m] = ym.split('-').map(Number);
            return `<option value="${ym}" ${ym === R.ym ? 'selected' : ''}>${y}年${m}月</option>`;
        }).join('');
    }

    function toolbarHtml() {
        const multi = R.members.length > 1;
        const chips = multi ? `<div class="mr-chips"><span class="mr-chips-label">表示する署所</span>${R.members.map(id => {
            const is = issues(id);
            const warn = is.expired.length || is.diff.length;
            return `<button type="button" class="mr-chip ${id === R.view ? 'cur' : ''}" data-dept="${id}">${h(deptOf(id).name)}${warn ? icon('warning') : ''}</button>`;
        }).join('')}</div>` : '';
        const viewName = deptOf(R.view).name;
        return `<div class="mr-toolbar">
            <label class="mr-ym">報告する月 <select id="mr-ym">${monthOptions()}</select></label>
            <div class="mr-actions">
                <button type="button" class="mr-btn" id="mr-reset">${icon('undo')}計算値に戻す</button>
                <button type="button" class="mr-btn" id="mr-print">${icon('print')}印刷</button>
                <button type="button" class="mr-btn ${multi ? '' : 'primary'}" id="mr-out-one">${icon('download')}${multi ? `${h(viewName)}だけ出力` : 'Excelを出力'}</button>
                ${multi ? `<button type="button" class="mr-btn primary" id="mr-out-all">${icon('library_books')}${h(deptOf(R.own).name)}署管内 ${R.members.length}署所をまとめて出力</button>` : ''}
            </div>
            <span class="mr-save" id="mr-save"></span>
        </div>${statusHtml()}${chips}${doneBoxHtml()}`;
    }

    // 本署（三次・庄原）に出す「管内の入力状況」
    function statusHtml() {
        if (R.members.length < 2) return '';
        const ids = Calc.branchesOf(R.own).filter(id => R.members.includes(id));
        if (!ids.length) return '';
        const list = ids.map(id => ({ id, ...doneOf(id) }));
        const finished = list.filter(x => x.done).length;
        const ok = finished === ids.length;
        return `<div class="mr-status ${ok ? 'ok' : ''}">
            <div class="mr-status-top">${icon(ok ? 'task_alt' : 'pending_actions')}<strong>管内の入力状況（${monthOf(R.ym)}月分）</strong>
                <span class="mr-status-sum">${ok ? `${ids.length}出張所すべて入力済みです` : `${ids.length}出張所のうち ${finished} が入力済み`}</span>
                <button type="button" class="mr-btn small" id="mr-done-refresh">${icon('refresh')}最新にする</button></div>
            <ul class="mr-status-list">${list.map(x => `<li class="${x.done ? 'ok' : 'no'}"><span>${h(deptOf(x.id).name)}</span><b>${x.done ? '済' : '未'}</b>${x.done && x.at ? `<small>${fmtAt(x.at)}</small>` : ''}</li>`).join('')}</ul>
        </div>`;
    }

    // 出張所の「○月分の入力を済ませました」のチェック欄（表示している署所が出張所のときだけ）
    function doneBoxHtml() {
        const id = R.view;
        if (!Calc.isBranch(id)) return '';
        const d = doneOf(id);
        const who = R.members.length > 1 ? `${deptOf(id).name}の` : '';
        const headName = deptOf(Calc.groupOf(id).head).name;
        return `<div class="mr-done-box ${d.done ? 'on' : ''}">
            <label class="mr-done"><input type="checkbox" id="mr-done" ${d.done ? 'checked' : ''}><span>${who}${monthOf(R.ym)}月分の入力を済ませました</span></label>
            <small>${d.done
                ? `${d.at ? `${fmtAt(d.at)} に` : ''}入力済みにしました。${h(headName)}署で入力状況を見られます。`
                : `入力が終わったらチェックしてください。${h(headName)}署で入力状況を見られます。`}</small></div>`;
    }

    function noticesHtml() {
        const id = R.view;
        const is = issues(id);
        const name = deptOf(id).name;
        const out = [];
        if (is.disposed.length) {
            out.push(`<div class="mr-notice warn">${icon('delete')}<div>${is.disposed.map(x =>
                `${h(x.label)}：使用期限 ${fmtYmd(x.exp)} の ${x.qty}個は期限が切れたため、<strong>この報告書では「廃棄数」に入れています。</strong>`).join('<br>')}
                <br><small>在庫管理の台帳の数は自動では減りません。実物を処分したら、いつもどおり「使った（廃棄した）」で記録してください。</small></div></div>`);
        }
        if (is.expired.length) {
            out.push(`<div class="mr-notice warn">${icon('warning')}<div>${h(name)}：台帳に期限切れのまま残っている物があります（${is.expired.map(x => `${h(x.label)} ${x.qty}個`).join('、')}）。<strong>期限切れのものは未計上です。</strong>
                <br><small>実物を処分したら「使った（廃棄した）」で記録してください。台帳の数は自動では変わりません。</small></div></div>`);
        }
        if (is.diff.length) {
            out.push(`<div class="mr-notice danger">${icon('error')}<div>「前月＋入庫−使用−廃棄」が在庫数と合わない行があります：${is.diff.map(h).join('、')}
                <br><small>手で直した数や、在庫調整がなかったかを確かめてください。このままでも出力はできます。</small></div></div>`);
        }
        if (is.changed.length) {
            out.push(`<div class="mr-notice warn">${icon('sync_problem')}<div>手で直した後に台帳の記録が変わり、計算の数が変わった行があります：${is.changed.map(h).join('、')}
                <br><small>手で直した数はそのままです。数字にマウスを乗せて確かめてください。</small></div></div>`);
        }
        if (is.prevMismatch.length) {
            out.push(`<div class="mr-notice info">${icon('history')}<div>前月在庫数が、先月出力した報告書の在庫数と違う行があります：${is.prevMismatch.map(x => `${h(x.label)}（先月の報告書 ${x.was}／今の計算 ${x.now}）`).join('、')}
                <br><button type="button" class="mr-btn small" id="mr-prev-fix">先月の報告書の数にする</button></div></div>`);
        }
        return out.join('');
    }

    function paperHtml() {
        const id = R.view;
        const d = deptOf(id);
        const cfg = R.deptCfg[id] || {};
        const checks = getChecks(id);
        const station = cfg.station != null ? cfg.station : Calc.defaultStationName(d);
        const checkRows = CHECK_TEXTS.map((q, i) => `<tr>
            <td class="c">${i + 1}</td><td class="mr-q">${q}</td>
            <td class="mr-mark ${checks[i] ? 'on' : ''}" data-i="${i}" data-v="1" title="クリックで「適」">適</td>
            <td class="mr-mark ${checks[i] ? '' : 'on'}" data-i="${i}" data-v="0" title="クリックで「否」">否</td></tr>`).join('');
        const rows = R.rows.map((row, ri) => rowHtml(id, row, ri)).join('');
        return `<div class="mr-paper" id="mr-paper">
            <div class="mr-form-no">第2号様式（第5条関係）</div>
            <div class="mr-title">医薬品管理状況報告書</div>
            <div class="mr-line right"><span>署所名</span><span>（</span><input class="mr-in mr-station" id="mr-station" value="${h(station)}" aria-label="署所名"><span>）</span></div>
            <div class="mr-line"><span class="mr-month">（${monthOf(R.ym)}）月</span><span class="mr-grow"></span><span>取扱責任者</span><span>（</span><input class="mr-in mr-manager" id="mr-manager" value="${h(cfg.manager || '')}" placeholder="氏名を入力" aria-label="取扱責任者"><span>）</span></div>
            <table class="mr-checks"><colgroup><col style="width:7%"><col><col style="width:10%"><col style="width:10%"></colgroup>
                <tr><td></td><td class="c">確認項目</td><td colspan="2" class="c small">↓該当に○を記入</td></tr>${checkRows}</table>
            <div class="mr-note">※確認は取扱責任者が行うこと。</div>
            <div class="mr-subtitle">医薬品出納・在庫状況一覧</div>
            <table class="mr-stock"><colgroup><col style="width:34%"><col><col><col><col><col></colgroup>
                <thead><tr><th>医　薬　品　名</th>${HEADERS.map(x => `<th>${x}</th>`).join('')}</tr></thead>
                <tbody>${rows}</tbody></table>
            <button type="button" class="mr-add-row" id="mr-add-row">${icon('add')}行を追加（全署所共通）</button>
        </div>`;
    }

    function rowHtml(id, row, ri) {
        const res = R.results[id][ri];
        const v = shown(id, ri);
        const ov = overridesOf(id, row);
        const bad = v[0] + v[1] - v[2] - v[3] !== v[4];
        const tag = row.manual ? '<span class="mr-tag">手入力</span>'
            : !row.itemIds.length ? '<span class="mr-tag warn">用品未設定</span>' : '';
        const cells = v.map((x, k) => {
            const cls = ['mr-num'];
            if (ov[k]) cls.push('ed');
            if (ov[k] && !res.manual && ov[k].calc !== res.values[k]) cls.push('chg');
            if (k === 4 && bad) cls.push('bad');
            if (k === 4 && res.details && res.details.expiredLeft.length) cls.push('ex');
            if (k === 3 && res.details && res.details.dispLots.length) cls.push('dsp');
            const txt = (k >= 1 && k <= 3 && !x) ? '' : x;
            return `<td class="${cls.join(' ')}" data-ri="${ri}" data-k="${k}">${txt}</td>`;
        }).join('');
        return `<tr><td class="mr-name" data-ri="${ri}">${h(row.label)}${tag}</td>${cells}</tr>`;
    }

    function helpHtml() {
        return `<div class="mr-help">
            <p>${icon('mouse')}数字にマウスを乗せると明細が出ます（スマホはタップ）。数字をダブルクリックすると数を直せます（Excel にだけ反映。台帳は変わりません）。</p>
            <p>${icon('edit_note')}医薬品名をダブルクリックすると、名前と「どの用品の数を入れるか」を選べます（全署所共通）。適・否はクリックで赤丸が移ります。</p>
            <p class="mr-legend"><span class="lg ed"></span>手で直した数　<span class="lg ex"></span>期限切れが台帳に残っている　<span class="lg dsp"></span>期限切れを廃棄に計上　<span class="lg bad"></span>式が合わない</p>
        </div>`;
    }

    // ---------- 明細（マウスを乗せる／タップ） ----------
    function itemNamesOf(row) {
        if (row.manual) return 'システム外（手入力）';
        if (!row.itemIds.length) return '未設定';
        const all = uniqueItems(ITEMS);
        return row.itemIds.map(id => all.find(i => i.id === id)?.name || `削除された用品（id ${id}）`).join(' ＋ ');
    }

    const lotsHtml = (list, empty = 'なし') => list.length
        ? list.map(l => `<div>期限 ${fmtYmd(l.exp)}　${l.qty}個</div>`).join('')
        : `<div class="mute">${empty}</div>`;
    const txHtml = (list, empty = '記録なし') => list.length
        ? list.map(t => `<div>${fmtMd(t.date)}　${h(t.what)}　${t.qty}個 <span class="mute">期限${fmtYmd(t.exp)}</span></div>`).join('')
        : `<div class="mute">${empty}</div>`;

    function tipHtml(cell) {
        const id = R.view;
        const ri = +cell.dataset.ri;
        const row = R.rows[ri];
        const res = R.results[id][ri];
        const name = deptOf(id).name;
        if (cell.classList.contains('mr-name')) {
            return `<div class="t-head">${h(row.label)}</div>
                <div>${h(name)}の数を入れる用品：<strong>${h(itemNamesOf(row))}</strong></div>
                <div class="mute small">${canHover ? 'ダブルクリックで、名前と用品を変えられます（全署所共通）' : ''}</div>
                ${canHover ? '' : '<button type="button" class="mr-btn small" data-act="map">名前・用品を変える</button>'}`;
        }
        const k = +cell.dataset.k;
        const m = monthOf(R.ym);
        const pm = monthOf(Calc.prevYm(R.ym));
        const titles = [`${pm}月末の在庫（期限内）`, `${m}月の入庫`, `${m}月の使用`, `${m}月の廃棄（期限切れ・報告書だけ）`, `${m}月末の在庫（期限内）`];
        const v = shown(id, ri);
        let body = '';
        if (res.manual) {
            body = `<div class="mute">システム外の行です。ダブルクリックで数を入れてください。${k === 0 ? '<br>前月在庫数は、先月出力した報告書の在庫数を引き継ぎます。' : ''}${k === 4 ? '<br>在庫数は「前月＋入庫−使用−廃棄」で出しています。' : ''}</div>`;
        } else {
            const d = res.details;
            if (k === 0) body = lotsHtml(d.prevLots);
            if (k === 1) body = txHtml(d.inTx);
            if (k === 2) body = txHtml(d.useTx);
            if (k === 3) {
                body = d.dispLots.length
                    ? d.dispLots.map(l => `<div>期限 ${fmtYmd(l.exp)}　${l.qty}個 → 期限切れのため廃棄に計上</div>`).join('')
                        + '<div class="note">報告書・Excel の中だけの廃棄です。台帳の数は変わりません。</div>'
                    : '<div class="mute">この月に期限が切れた物はありません</div>';
                if (d.afterExpiry.length) body += `<div class="sub">期限切れ後の処分（廃棄数に含む）</div>${txHtml(d.afterExpiry)}`;
                if (d.ignored.length) body += `<div class="sub mute">前月までに期限切れの物の記録（未計上）</div><div class="mute">${txHtml(d.ignored)}</div>`;
            }
            if (k === 4) {
                body = lotsHtml(d.stockLots);
                if (d.expiredLeft.length) body += `<div class="danger">期限切れのものは未計上：${d.expiredLeft.map(l => `期限 ${fmtYmd(l.exp)} ${l.qty}個`).join('、')}</div>`;
            }
        }
        if (k === 4) {
            const f = v[0] + v[1] - v[2] - v[3];
            body += `<div class="formula ${f === v[4] ? '' : 'danger'}">計算　${v[0]} ＋ ${v[1]} − ${v[2]} − ${v[3]} ＝ ${f}${f === v[4] ? '' : `（在庫数 ${v[4]} と合いません）`}</div>`;
        }
        const ov = overridesOf(id, row)[k];
        if (ov) {
            body += `<div class="edited">計算では ${ov.calc}、手で ${ov.v} に変更（Excel にだけ反映。台帳は変わりません）</div>`;
            if (!res.manual && ov.calc !== res.values[k]) body += `<div class="danger">手で直した後に台帳の記録が変わり、今の計算は ${res.values[k]} です</div>`;
        }
        return `<div class="t-head">${h(row.label)}　${titles[k]}</div>
            <div class="mute small">${h(name)}・システムの用品：${h(itemNamesOf(row))}</div>
            <div class="t-body">${body}</div>
            ${canHover ? '' : '<button type="button" class="mr-btn small" data-act="edit">数を直す</button>'}`;
    }

    function showTip(cell, sticky) {
        if (R.editing) return;
        let tip = $$('mr-tip');
        if (!tip) {
            tip = document.createElement('div');
            tip.id = 'mr-tip';
            tip.className = 'mr-tip';
            tip.setAttribute('role', 'tooltip');
            tip.addEventListener('click', e => {
                const act = e.target.closest('[data-act]');
                if (!act || !R.tipCell) return;
                const cell2 = R.tipCell;
                hideTip();
                if (act.dataset.act === 'edit') editCell(cell2);
                if (act.dataset.act === 'map') openMap(+cell2.dataset.ri);
            });
            document.body.appendChild(tip);
        }
        tip.innerHTML = tipHtml(cell);
        tip.classList.toggle('sticky', !!sticky);
        tip.style.display = 'block';
        R.tipCell = cell;
        R.tipSticky = !!sticky;
        const r = cell.getBoundingClientRect();
        const tw = tip.offsetWidth, th = tip.offsetHeight;
        let x = r.left + r.width / 2 - tw / 2;
        x = Math.max(8, Math.min(x, window.innerWidth - tw - 8));
        let y = r.top - th - 8;
        if (y < 8) y = r.bottom + 8;
        tip.style.left = x + 'px';
        tip.style.top = y + 'px';
    }

    function hideTip() {
        const tip = $$('mr-tip');
        if (tip) tip.style.display = 'none';
        R.tipCell = null;
        R.tipSticky = false;
    }

    // ---------- 数の手直し ----------
    function editCell(td) {
        if (R.editing) return;
        hideTip();
        R.editing = true;
        const ri = +td.dataset.ri, k = +td.dataset.k;
        const v = shown(R.view, ri)[k];
        td.classList.add('editing');
        td.innerHTML = `<input type="number" min="0" step="1" inputmode="numeric" class="mr-cell-in" value="${v ?? 0}" aria-label="${HEADERS[k]}">`;
        const inp = td.querySelector('input');
        inp.focus();
        inp.select();
        let done = false;
        const finish = save => {
            if (done) return;
            done = true;
            R.editing = false;
            if (save) {
                let n = Math.round(Number(inp.value));
                if (!Number.isFinite(n) || n < 0) n = 0;
                setValue(R.view, ri, k, n);
            }
            renderAll();
        };
        inp.addEventListener('keydown', e => {
            if (e.key === 'Enter') { e.preventDefault(); finish(true); }
            else if (e.key === 'Escape') { e.stopPropagation(); finish(false); }
        });
        inp.addEventListener('blur', () => finish(true));
    }

    // ---------- 行の設定（医薬品名のダブルクリック） ----------
    function itemGroups() {
        const seen = new Set();
        const groups = [];
        for (const c of CATEGORIES.filter(c => c.type !== 'user')) {
            const its = ITEMS.filter(i => i.categoryId === c.id && !seen.has(i.id));
            its.forEach(i => seen.add(i.id));
            if (its.length) groups.push({ name: c.name, items: its });
        }
        const rest = uniqueItems(ITEMS).filter(i => !seen.has(i.id));
        if (rest.length) groups.push({ name: 'その他', items: rest });
        return groups;
    }

    function nowCount(itemId) {
        const today = todayJst();
        return R.stocks.filter(s => +s.department_id === R.view && +s.item_id === itemId && Calc.inDate(s.expiry_date, today))
            .reduce((a, s) => a + +s.quantity, 0);
    }

    function openMap(ri) {
        hideTip();
        closeDialog(); // 二重に開かない
        const isNew = ri < 0;
        const src = isNew ? { id: 'r' + Date.now().toString(36), label: '', itemIds: [], manual: false } : R.rows[ri];
        R.map = { ri, isNew, row: { ...src, itemIds: src.itemIds.slice() } };
        const bg = document.createElement('div');
        bg.id = 'mr-dialog-bg';
        bg.className = 'mr-dialog-bg';
        bg.innerHTML = `<div class="mr-dialog" role="dialog" aria-modal="true" aria-labelledby="mr-map-title">
            <h3 id="mr-map-title">${isNew ? '行を追加' : 'この行に入れる数'}</h3>
            <label class="mr-field">表に印刷する名前<input id="mr-map-name" maxlength="40" value="${h(src.label)}" placeholder="例：アドレナリン"></label>
            <p class="mr-hint">Excel では全角12文字くらいを超えると、名前が途中までしか見えません。</p>
            <div class="mr-field">数を入れる用品<span class="mr-hint">（複数選ぶと合計します。右の数は${h(deptOf(R.view).name)}の今の在庫・期限内）</span></div>
            <input id="mr-map-q" class="mr-map-q" placeholder="用品を探す（例：エタノール）" autocomplete="off">
            <div class="mr-map-list" id="mr-map-list"></div>
            <label class="mr-map-manual"><input type="checkbox" id="mr-map-manual" ${src.manual ? 'checked' : ''}> システム外（毎月手で数を入れる）</label>
            <p class="mr-hint strong">${icon('groups')}この設定は全署所共通です。変えると、ほかの署所の表も同じになります。</p>
            <p class="mr-map-err" id="mr-map-err" role="alert"></p>
            <div class="mr-map-actions">
                ${isNew ? '' : `<button type="button" class="mr-btn" data-map="up" aria-label="上へ">${icon('arrow_upward')}</button>
                <button type="button" class="mr-btn" data-map="down" aria-label="下へ">${icon('arrow_downward')}</button>
                <button type="button" class="mr-btn danger" data-map="delete">この行を削除</button>`}
                <span class="mr-grow"></span>
                <button type="button" class="mr-btn" data-map="cancel">キャンセル</button>
                <button type="button" class="mr-btn primary" data-map="save">保存</button>
            </div></div>`;
        document.body.appendChild(bg);
        renderMapList();
        bg.addEventListener('click', e => {
            if (e.target === bg) return closeDialog();
            const b = e.target.closest('[data-map]');
            if (b) mapAction(b.dataset.map);
        });
        $$('mr-map-q').addEventListener('input', renderMapList);
        $$('mr-map-manual').addEventListener('change', e => {
            R.map.row.manual = e.target.checked;
            renderMapList();
            $$('mr-map-err').textContent = '';
        });
        $$('mr-map-list').addEventListener('change', e => {
            const cb = e.target.closest('input[type=checkbox]');
            if (!cb) return;
            const iid = +cb.value;
            const ids = R.map.row.itemIds.filter(x => x !== iid);
            if (cb.checked) ids.push(iid);
            R.map.row.itemIds = ids;
            $$('mr-map-err').textContent = '';
        });
        $$('mr-map-name').focus();
    }

    function renderMapList() {
        const q = ($$('mr-map-q').value || '').trim();
        const disabled = R.map.row.manual;
        const html = itemGroups().map(g => {
            const its = g.items.filter(i => !q || i.name.includes(q));
            if (!its.length) return '';
            return `<div class="mr-map-cat">${h(g.name)}</div>` + its.map(i => `<label class="mr-map-item ${disabled ? 'off' : ''}">
                <input type="checkbox" value="${i.id}" ${R.map.row.itemIds.includes(i.id) ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
                <span class="mr-grow">${h(i.name)}</span><span class="mr-map-count">${nowCount(i.id)}</span></label>`).join('');
        }).join('');
        $$('mr-map-list').innerHTML = html || '<div class="mute">見つかりません</div>';
    }

    async function mapAction(act) {
        const m = R.map;
        if (act === 'cancel') return closeDialog();
        if (act === 'up' || act === 'down') {
            const j = m.ri + (act === 'up' ? -1 : 1);
            if (j < 0 || j >= R.rows.length) return;
            [R.rows[m.ri], R.rows[j]] = [R.rows[j], R.rows[m.ri]];
            m.ri = j;
            computeAll();
            renderAll();
            await saveRows();
            return;
        }
        if (act === 'delete') {
            if (!confirm(`「${R.rows[m.ri].label}」の行を削除しますか？\n全署所の表から消えます。台帳の在庫は変わりません。`)) return;
            R.rows.splice(m.ri, 1);
            closeDialog();
            computeAll();
            renderAll();
            await saveRows();
            return;
        }
        if (act === 'save') {
            const label = $$('mr-map-name').value.trim();
            if (!label) { $$('mr-map-err').textContent = '表に印刷する名前を入れてください'; return; }
            if (!m.row.manual && !m.row.itemIds.length) { $$('mr-map-err').textContent = '用品を1つ以上選ぶか、「システム外」にしてください'; return; }
            const row = { id: m.row.id, label, manual: m.row.manual, itemIds: m.row.manual ? [] : m.row.itemIds.slice() };
            if (m.isNew) R.rows.push(row); else R.rows[m.ri] = row;
            closeDialog();
            computeAll();
            renderAll();
            await saveRows();
        }
    }

    function closeDialog() {
        document.querySelectorAll('.mr-dialog-bg').forEach(bg => bg.remove());
        R.map = null;
    }

    // ---------- Excel 出力 ----------
    async function getTemplate() {
        if (!R.template) {
            const res = await fetch(TEMPLATE_URL, { cache: 'no-cache' });
            if (!res.ok) throw new Error('雛形の Excel（report/template.xlsx）を読み込めませんでした');
            R.template = new Uint8Array(await res.arrayBuffer());
        }
        return R.template;
    }

    function sheetData(id, sheetName) {
        const d = deptOf(id);
        const cfg = R.deptCfg[id] || {};
        return {
            sheetName,
            station: cfg.station != null ? cfg.station : Calc.defaultStationName(d),
            month: monthOf(R.ym),
            manager: cfg.manager || '',
            checks: getChecks(id),
            rows: R.rows.map((row, ri) => ({ label: row.label, values: shown(id, ri) }))
        };
    }

    function download(bytes, name) {
        const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    }

    async function output(ids) {
        if (typeof DecompressionStream === 'undefined') {
            alert('このブラウザでは Excel を作れません。Chrome か Edge の新しい版で開いてください。');
            return;
        }
        showLoading(true);
        try {
            const tpl = await getTemplate();
            const single = ids.length === 1;
            const bytes = await Xlsx.buildWorkbook(tpl, ids.map(id => sheetData(id, single ? '新様式' : deptOf(id).name)));
            const m = monthOf(R.ym);
            download(bytes, single
                ? `医薬品管理状況報告書（${deptOf(ids[0]).name}${m}月）.xlsx`
                : `医薬品管理状況報告書（${deptOf(R.own).name}署管内${m}月）.xlsx`);
            // 出力した数を残す（翌月に「前月在庫数が先月の報告書と違う」を知らせるため）
            for (const id of ids) {
                rep(id).output = { values: Object.fromEntries(R.rows.map((row, ri) => [row.id, shown(id, ri)])), at: new Date().toISOString() };
                saveReport(id, 0);
            }
        } catch (e) {
            console.error(e);
            alert('Excel を作れませんでした。\n' + (e.message || e));
        } finally {
            showLoading(false);
        }
    }

    function confirmGroup() {
        closeDialog();
        const list = R.members.map(id => {
            const is = issues(id);
            const notes = [];
            if (is.expired.length) notes.push('期限切れ未計上あり');
            if (is.disposed.length) notes.push('期限切れを廃棄に計上');
            if (is.edited) notes.push('手で直した数あり');
            if (is.diff.length) notes.push('式が合わない行あり');
            if (getChecks(id).some(c => !c)) notes.push('「否」あり');
            if (!(R.deptCfg[id] && R.deptCfg[id].manager)) notes.push('取扱責任者が空欄');
            const donePill = !Calc.isBranch(id) ? ''
                : doneOf(id).done ? '<span class="mr-pill ok">入力済み</span>' : '<span class="mr-pill no">入力がまだ</span>';
            return `<li><strong>${h(deptOf(id).name)}</strong>　${donePill}${notes.length ? notes.map(n => `<span class="mr-pill">${n}</span>`).join('') : '<span class="mute">気になる点なし</span>'}</li>`;
        }).join('');
        const notDone = R.members.filter(id => Calc.isBranch(id) && !doneOf(id).done);
        const notDoneHtml = notDone.length
            ? `<p class="mr-hint strong">${icon('warning')}${notDone.map(id => h(deptOf(id).name)).join('・')}は、${monthOf(R.ym)}月分の入力が済んでいません。このまま出力すると、入力の途中の数が入ります。</p>` : '';
        const bg = document.createElement('div');
        bg.id = 'mr-dialog-bg';
        bg.className = 'mr-dialog-bg';
        bg.innerHTML = `<div class="mr-dialog" role="dialog" aria-modal="true" aria-labelledby="mr-group-title">
            <h3 id="mr-group-title">${h(deptOf(R.own).name)}署管内 ${R.members.length}署所をまとめて出力</h3>
            <p>1つの Excel ファイルに、署所ごとのシートで出力します（${monthOf(R.ym)}月分）。</p>
            <ul class="mr-group-list">${list}</ul>
            ${notDoneHtml}
            <p class="mr-hint">気になる点は「表示する署所」で切り替えて確かめられます。</p>
            <div class="mr-map-actions"><span class="mr-grow"></span>
                <button type="button" class="mr-btn" data-g="cancel">やめる</button>
                <button type="button" class="mr-btn primary" data-g="ok">このまま出力</button></div></div>`;
        document.body.appendChild(bg);
        bg.addEventListener('click', e => {
            if (e.target === bg) return closeDialog();
            const b = e.target.closest('[data-g]');
            if (!b) return;
            closeDialog();
            if (b.dataset.g === 'ok') output(R.members.slice());
        });
    }

    // ---------- 操作 ----------
    function onClick(e) {
        const t = e.target;
        const chip = t.closest('.mr-chip');
        if (chip) { R.view = +chip.dataset.dept; renderAll(); return; }
        const mark = t.closest('.mr-mark');
        if (mark) {
            const r = rep(R.view);
            const checks = getChecks(R.view);
            checks[+mark.dataset.i] = mark.dataset.v === '1';
            r.checks = checks;
            saveReport(R.view);
            renderAll();
            return;
        }
        const btn = t.closest('button');
        if (btn) {
            switch (btn.id) {
                case 'mr-reset': {
                    const r = rep(R.view);
                    if (!r.overrides || !Object.keys(r.overrides).length) { alert('手で直した数はありません。'); return; }
                    if (!confirm(`${deptOf(R.view).name}の、手で直した数をすべて計算の数に戻しますか？`)) return;
                    r.overrides = {};
                    saveReport(R.view);
                    renderAll();
                    return;
                }
                case 'mr-print': hideTip(); window.print(); return;
                case 'mr-out-one': output([R.view]); return;
                case 'mr-out-all': confirmGroup(); return;
                case 'mr-done-refresh': refreshDone(); return;
                case 'mr-add-row': openMap(-1); return;
                case 'mr-prev-fix': {
                    const is = issues(R.view);
                    is.prevMismatch.forEach(x => setValue(R.view, x.ri, 0, x.was));
                    renderAll();
                    return;
                }
            }
        }
        if (!canHover) {
            const cell = t.closest('.mr-num, .mr-name');
            if (cell && !R.editing) {
                if (R.tipSticky && R.tipCell === cell) hideTip(); else showTip(cell, true);
            }
        }
    }

    function onDblClick(e) {
        const num = e.target.closest('.mr-num');
        if (num && !num.classList.contains('editing')) { editCell(num); return; }
        const name = e.target.closest('.mr-name');
        if (name) openMap(+name.dataset.ri);
    }

    function onChange(e) {
        if (e.target.id === 'mr-ym') {
            if (!/^\d{4}-\d{2}$/.test(e.target.value)) return;
            R.ym = e.target.value;
            reload();
        }
        if (e.target.id === 'mr-done') setDone(R.view, e.target.checked);
    }

    function onInput(e) {
        const id = R.view;
        if (e.target.id === 'mr-station') { R.deptCfg[id] = R.deptCfg[id] || {}; R.deptCfg[id].station = e.target.value; saveDept(id); }
        if (e.target.id === 'mr-manager') { R.deptCfg[id] = R.deptCfg[id] || {}; R.deptCfg[id].manager = e.target.value; saveDept(id); }
    }

    function onOver(e) {
        if (!canHover || R.editing) return;
        const cell = e.target.closest('.mr-num, .mr-name');
        if (cell && cell !== R.tipCell) showTip(cell, false);
    }

    function onOut(e) {
        if (!canHover || R.tipSticky) return;
        const cell = e.target.closest('.mr-num, .mr-name');
        if (cell && !cell.contains(e.relatedTarget)) hideTip();
    }

    window.MedReportUI = { onDashboard, open };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
