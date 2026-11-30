// 医薬品管理状況報告書の数を、backup/ の JSON（毎日の自動バックアップ）から計算して表示する。
// 画面と同じ計算（report/calc.js）を使うので、画面の数がおかしいと思ったときの確認に使える。
// 台帳（Supabase）には接続しない。読むのは backup/ だけ。
//
//   npm run report:check -- 2026-11          … 管内の全署所を表示
//   npm run report:check -- 2026-11 5        … 三和（id=5）だけ
//   npm run report:check -- 2026-11 --xlsx 出力.xlsx   … 三次署管内をまとめた Excel も作る（雛形の確認用）
//
// 「差」が 0 でない行は「前月＋入庫−使用−廃棄」と在庫数が合っていない（在庫調整があった等）。
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Calc = require('../report/calc.js');
const Xlsx = require('../report/xlsx.js');

const args = process.argv.slice(2);
const xlsxAt = args.indexOf('--xlsx');
const xlsxOut = xlsxAt >= 0 ? args.splice(xlsxAt, 2)[1] : null;
const now = new Date(Date.now() + 9 * 3600e3);
const ym = args[0] || `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
const onlyDept = args[1] ? Number(args[1]) : null;

const load = async name => JSON.parse(await readFile(new URL(`../backup/${name}.json`, import.meta.url), 'utf8'));
const [departments, stocks, transactions, items] = await Promise.all([
    load('departments').catch(() => null), load('stocks'), load('transactions'), load('items')
]);
const deptName = id => departments?.find(d => d.id === id)?.name
    ?? { 2: '三次', 3: '作木', 4: '吉舎', 5: '三和', 6: '口和', 7: '甲奴', 8: '庄原', 9: '西城', 10: '高野', 11: '東城' }[id] ?? `id${id}`;
const itemName = id => items.find(i => i.id === id)?.name ?? `id${id}`;

const { startMs } = Calc.monthBounds(ym);
const txs = transactions.filter(t => new Date(t.timestamp).getTime() >= startMs);
const rows = Calc.DEFAULT_ROWS;
const depts = Calc.REPORT_GROUPS.flatMap(g => g.members).filter(id => onlyDept == null || id === onlyDept);

console.log(`${ym} の医薬品管理状況報告書（backup/ ${transactions.length}件の記録から計算）\n`);
let bad = 0;
const results = {};
for (const deptId of depts) {
    console.log(`■ ${deptName(deptId)}`);
    results[deptId] = rows.map(row => {
        const r = Calc.computeRow(row, deptId, ym, stocks, txs);
        const [p, i, u, w, s] = r.values;
        const left = r.details.expiredLeft.reduce((a, x) => a + x.qty, 0);
        if (r.diff !== 0) bad++;
        console.log(`  ${row.label.padEnd(14, '　')} 前月${String(p).padStart(3)} 入庫${String(i).padStart(3)} 使用${String(u).padStart(3)} 廃棄${String(w).padStart(3)} 在庫${String(s).padStart(3)}`
            + (r.diff ? `  差${r.diff}` : '') + (left ? `  （期限切れ未計上 ${left}個）` : '')
            + `  ← ${row.itemIds.map(itemName).join('＋')}`);
        return r.values;
    });
}
console.log(bad ? `\n式が合わない行: ${bad}` : '\nすべての行で「前月＋入庫−使用−廃棄＝在庫」が合っています。');

if (xlsxOut) {
    const tpl = await readFile(new URL('../report/template.xlsx', import.meta.url));
    const group = Calc.REPORT_GROUPS[0];
    const month = Number(ym.split('-')[1]);
    const sheets = group.members.map((id, k) => ({
        sheetName: deptName(id),
        station: Calc.defaultStationName({ id, name: deptName(id), fullName: deptName(id) + (id === group.head ? '署' : '出張所') }),
        month, manager: '',
        checks: Array.from({ length: Calc.CHECK_COUNT }, (_, j) => !(k === 1 && j === 7)), // 作木の8番だけ「否」にして赤丸の移動を確かめる
        rows: rows.map((row, j) => ({ label: row.label, values: results[id]?.[j] ?? [0, 0, 0, 0, 0] }))
    }));
    const bytes = await Xlsx.buildWorkbook(new Uint8Array(tpl), sheets);
    await writeFile(xlsxOut, bytes);
    console.log(`Excel を書き出しました: ${xlsxOut}`);
}
