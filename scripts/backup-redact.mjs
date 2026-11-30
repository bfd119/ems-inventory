// バックアップに載せてはいけない個人情報を、書き出す前に取り除く。
//
// backup/ は public リポジトリ（bfd119/ems-inventory）に毎日コミットされる。
// 職員の氏名など、誰でも読める場所に置いてはいけない値はここで落とす。
// （宛先メールアドレスを Secrets に置いているのと同じ考え方）
//
// 新しく「人の名前を保存する場所」を system_settings に作ったら、
// 下の REDACT_RULES に1行足すこと。足し忘れると翌朝のバックアップで公開される。
//
// このファイルは Supabase にも .env にも依存しない。
// 動作確認:  node scripts/test-backup-redact.mjs

/**
 * 取り除く項目の一覧。
 *   keyPrefix … system_settings の key がこの文字で始まる行が対象
 *   fields    … その行の value から消す項目名
 */
export const REDACT_RULES = [
    // 医薬品管理状況報告書の取扱責任者（report/ui.js が保存する。値は {station, manager, updated_at}）
    { keyPrefix: 'medicine_report_dept_', fields: ['manager'] },
];

/**
 * system_settings の行（{key, value, updated_at}）から個人情報を取り除いた写しを返す。
 * 元の rows は変更しない。value が連想配列でない行（文字列など）は、そのまま返す。
 */
export function redactSettingRows(rows) {
    return rows.map((row) => {
        const value = row?.value;
        if (value === null || typeof value !== 'object' || Array.isArray(value)) return row;

        const fields = REDACT_RULES
            .filter((rule) => typeof row.key === 'string' && row.key.startsWith(rule.keyPrefix))
            .flatMap((rule) => rule.fields);
        if (fields.length === 0) return row;

        // 項目ごと取り除く（'' や伏せ字に置き換えない）。
        // 復元したときに伏せ字が氏名として入ってしまうのを避け、
        // 画面の「取扱責任者が空欄」の注意で入れ直しに気づけるようにするため。
        const kept = Object.fromEntries(Object.entries(value).filter(([k]) => !fields.includes(k)));
        return { ...row, value: kept };
    });
}
