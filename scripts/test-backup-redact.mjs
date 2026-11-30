// バックアップから氏名が消えることの確認。.env も本物の Supabase も使わない。
//
//   node scripts/test-backup-redact.mjs
//
// 1. redactSettingRows に氏名入りの架空の行を渡して、氏名が出ないことを確かめる。
// 2. 自分のパソコン上に偽の Supabase（架空の行を返すだけ）を立て、
//    scripts/backup.mjs を実際に動かして、書き出された backup/system_settings.json に
//    氏名が無いことを確かめる。書き出し先は一時フォルダで、このリポジトリの backup/ は触らない。
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactSettingRows } from './backup-redact.mjs';

const NAME_A = '架空 太郎';
const NAME_B = '架空 花子';

const fakeSettings = () => [
    { key: 'medicine_report_dept_5', updated_at: '2026-11-30T03:00:00+00:00', value: { station: '三和出張所', manager: NAME_A, updated_at: '2026-11-30T03:00:00.000Z' } },
    { key: 'medicine_report_dept_8', updated_at: '2026-11-30T03:00:00+00:00', value: { station: '庄原消防署', manager: NAME_B, updated_at: '2026-11-30T03:00:00.000Z' } },
    { key: 'medicine_report_dept_9', updated_at: '2026-11-30T03:00:00+00:00', value: { station: '西城出張所', manager: '', updated_at: '2026-11-30T03:00:00.000Z' } },
    { key: 'medicine_report_5_2026-11', updated_at: '2026-11-30T03:00:00+00:00', value: { checks: [true, false], updated_at: '2026-11-30T03:00:00.000Z' } },
    { key: 'medicine_report_rows', updated_at: '2026-11-30T03:00:00+00:00', value: { rows: [{ label: 'アドレナリン' }] } },
    { key: 'reminder_config', updated_at: '2026-02-14T02:25:24.951536+00:00', value: { enabled: true, schedule_days: [30, 10] } },
];

// ---------- 1. 関数だけの確認 ----------
{
    const input = fakeSettings();
    const before = JSON.stringify(input);
    const out = redactSettingRows(input);
    const text = JSON.stringify(out);

    assert.ok(!text.includes(NAME_A) && !text.includes(NAME_B), '氏名が出力に残っている');
    assert.ok(!text.includes('"manager"'), 'manager の項目が出力に残っている');
    assert.equal(JSON.stringify(input), before, '渡した配列を書き換えてしまっている');
    assert.equal(out.length, input.length, '行数が変わっている');

    // 氏名以外は残る（復元に使えるように）
    assert.deepEqual(out[0].value, { station: '三和出張所', updated_at: '2026-11-30T03:00:00.000Z' });
    assert.equal(out[0].key, 'medicine_report_dept_5');
    assert.equal(out[0].updated_at, '2026-11-30T03:00:00+00:00');
    // 氏名が空の行も同じ形にそろう
    assert.deepEqual(Object.keys(out[2].value).sort(), ['station', 'updated_at']);
    // 関係ない行は一切変えない
    assert.deepEqual(out[3], input[3]);
    assert.deepEqual(out[4], input[4]);
    assert.deepEqual(out[5], input[5]);

    // 想定外の形でも落ちない・氏名の行以外は触らない
    const odd = [{ key: 'medicine_report_dept_1', value: 'x' }, { key: 'medicine_report_dept_2', value: null }, { key: 'medicine_report_dept_3', value: [1] }];
    assert.deepEqual(redactSettingRows(odd), odd);
    console.log('OK  1. redactSettingRows: 氏名は出力に出ない・ほかは変わらない');
}

// ---------- 2. backup.mjs を偽の Supabase につないで通しで確認 ----------
{
    const server = http.createServer((req, res) => {
        const table = new URL(req.url, 'http://x').pathname.split('/').pop();
        const rows = table === 'system_settings' ? fakeSettings() : [];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(rows));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const dir = await mkdtemp(join(tmpdir(), 'backup-redact-test-'));
    try {
        const script = fileURLToPath(new URL('./backup.mjs', import.meta.url));
        const { stdout } = await new Promise((resolve, reject) => {
            execFile(
                process.execPath,
                [script],
                {
                    cwd: dir, // backup.mjs は ./backup/ に書くので、一時フォルダの中に出す
                    env: {
                        ...process.env,
                        SUPABASE_URL: `http://127.0.0.1:${server.address().port}`, // 本物ではなく偽サーバー
                        SUPABASE_SECRET_KEY: 'dummy-key-for-test',
                    },
                },
                (err, so, se) => (err ? reject(new Error(`backup.mjs が失敗: ${err.message}\n${so}\n${se}`)) : resolve({ stdout: so })),
            );
        });
        assert.ok(stdout.includes('system_settings: 6 件'), `件数が想定と違う:\n${stdout}`);

        const text = await readFile(join(dir, 'backup', 'system_settings.json'), 'utf8');
        assert.ok(!text.includes(NAME_A) && !text.includes(NAME_B), 'backup/system_settings.json に氏名が出ている');
        assert.ok(!text.includes('manager'), 'backup/system_settings.json に manager が残っている');
        const rows = JSON.parse(text);
        assert.equal(rows.length, 6);
        assert.deepEqual(rows.find((r) => r.key === 'medicine_report_dept_5').value, { station: '三和出張所', updated_at: '2026-11-30T03:00:00.000Z' });
        assert.deepEqual(rows.find((r) => r.key === 'reminder_config').value, { enabled: true, schedule_days: [30, 10] });

        const meta = JSON.parse(await readFile(join(dir, 'backup', '_meta.json'), 'utf8'));
        assert.deepEqual(meta.failures, []);
        assert.equal(meta.counts.system_settings, 6);
        console.log('OK  2. backup.mjs（偽の Supabase につないで実行）: 書き出されたファイルに氏名は無い');
    } finally {
        server.close();
        await rm(dir, { recursive: true, force: true });
    }
}

console.log('すべて OK');
