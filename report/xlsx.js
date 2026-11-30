// =====================================================
// 医薬品管理状況報告書 ― Excel（.xlsx）の組み立て
//
// report/template.xlsx（原本の様式から名前などを消したもの）を雛形にして、
// セルの値と、確認項目の赤丸（楕円の図形）の位置だけを書き換える。
// 表計算ライブラリで作り直すと赤丸の図形や書式が消えるため、この方法にしている。
//
// .xlsx は zip なので、zip の読み書きもここで行う（外部ライブラリなし）。
//   読み: ブラウザ標準の DecompressionStream('deflate-raw')
//   書き: 無圧縮（Excel はそのまま開ける）
//
// 雛形のセルの位置（様式が変わったらここを直す）
//   I3 署所名 / A5 「(11)月」 / I5 取扱責任者
//   L8〜L16 確認項目1〜9の「適」、N8〜N16 が「否」。赤丸は図形で、適なら L〜M 列、否なら N〜O 列に置く
//   21行目から 医薬品名 A:D / 前月在庫数 E:F / 入庫数 G:H / 使用数 I:J / 廃棄数 K:L / 在庫数 M:O
//
// ブラウザ（window.MedReportXlsx）と Node（require）の両方で使える。
// =====================================================
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.MedReportXlsx = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const enc = new TextEncoder();
    const dec = new TextDecoder();

    // ---------- zip を読む ----------
    async function inflateRaw(u8) {
        const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
    }

    async function unzip(u8) {
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        let eocd = -1;
        for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
            if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
        }
        if (eocd < 0) throw new Error('雛形の Excel を読めませんでした');
        const count = dv.getUint16(eocd + 10, true);
        let p = dv.getUint32(eocd + 16, true);
        const files = new Map();
        const order = [];
        for (let n = 0; n < count; n++) {
            if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('雛形の Excel が壊れています');
            const method = dv.getUint16(p + 10, true);
            const csize = dv.getUint32(p + 20, true);
            const nlen = dv.getUint16(p + 28, true);
            const xlen = dv.getUint16(p + 30, true);
            const clen = dv.getUint16(p + 32, true);
            const off = dv.getUint32(p + 42, true);
            const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
            const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
            const raw = u8.subarray(start, start + csize);
            let data;
            if (method === 0) data = raw.slice();
            else if (method === 8) data = await inflateRaw(raw);
            else throw new Error('雛形の Excel の圧縮形式に対応していません: ' + method);
            files.set(name, data);
            order.push(name);
            p += 46 + nlen + xlen + clen;
        }
        return { files, order };
    }

    // ---------- zip を書く（無圧縮） ----------
    const CRC_TABLE = (() => {
        const t = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
            t[n] = c >>> 0;
        }
        return t;
    })();
    function crc32(u8) {
        let c = 0xFFFFFFFF;
        for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
        return (c ^ 0xFFFFFFFF) >>> 0;
    }

    function zip(entries) {
        const now = new Date();
        const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
        const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
        const chunks = [];
        const centrals = [];
        let offset = 0;
        for (const e of entries) {
            const name = enc.encode(e.name);
            const data = typeof e.data === 'string' ? enc.encode(e.data) : e.data;
            const crc = crc32(data);
            const lh = new Uint8Array(30 + name.length);
            const lv = new DataView(lh.buffer);
            lv.setUint32(0, 0x04034b50, true);
            lv.setUint16(4, 20, true);
            lv.setUint16(6, 0x0800, true); // ファイル名は UTF-8
            lv.setUint16(8, 0, true); // 無圧縮
            lv.setUint16(10, dosTime, true);
            lv.setUint16(12, dosDate, true);
            lv.setUint32(14, crc, true);
            lv.setUint32(18, data.length, true);
            lv.setUint32(22, data.length, true);
            lv.setUint16(26, name.length, true);
            lh.set(name, 30);

            const ch = new Uint8Array(46 + name.length);
            const cv = new DataView(ch.buffer);
            cv.setUint32(0, 0x02014b50, true);
            cv.setUint16(4, 20, true);
            cv.setUint16(6, 20, true);
            cv.setUint16(8, 0x0800, true);
            cv.setUint16(10, 0, true);
            cv.setUint16(12, dosTime, true);
            cv.setUint16(14, dosDate, true);
            cv.setUint32(16, crc, true);
            cv.setUint32(20, data.length, true);
            cv.setUint32(24, data.length, true);
            cv.setUint16(28, name.length, true);
            cv.setUint32(42, offset, true);
            ch.set(name, 46);

            chunks.push(lh, data);
            centrals.push(ch);
            offset += lh.length + data.length;
        }
        const cdSize = centrals.reduce((a, c) => a + c.length, 0);
        const end = new Uint8Array(22);
        const ev = new DataView(end.buffer);
        ev.setUint32(0, 0x06054b50, true);
        ev.setUint16(8, entries.length, true);
        ev.setUint16(10, entries.length, true);
        ev.setUint32(12, cdSize, true);
        ev.setUint32(16, offset, true);
        const out = new Uint8Array(offset + cdSize + end.length);
        let p = 0;
        for (const part of [...chunks, ...centrals, end]) { out.set(part, p); p += part.length; }
        return out;
    }

    // ---------- シートの書き換え ----------
    const COLS = 'ABCDEFGHIJKLMNO'.split('');
    const FIRST_ROW = 21; // 表の1行目
    const FALLBACK_STYLES = [35, 35, 35, 35, 30, 30, 30, 30, 30, 30, 30, 30, 26, 26, 26];
    const ROW_MERGES = [['A', 'D'], ['E', 'F'], ['G', 'H'], ['I', 'J'], ['K', 'L'], ['M', 'O']];
    const CHECK_FIRST_ROW0 = 7; // 確認項目1 は8行目（図形の行番号は0始まり）
    const COL_OK = [11, 12]; // 適 = L〜M
    const COL_NG = [13, 14]; // 否 = N〜O

    const escXml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const cellRe = ref => new RegExp(`<c r="${ref}"([^>]*?)(?:/>|>([\\s\\S]*?)</c>)`);
    const styleAttr = attrs => { const m = /\ss="(\d+)"/.exec(attrs || ''); return m ? ` s="${m[1]}"` : ''; };
    const strCell = (ref, s, text) => (text === '' || text == null)
        ? `<c r="${ref}"${s}/>`
        : `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escXml(text)}</t></is></c>`;
    const numCell = (ref, s, n) => (n === '' || n == null)
        ? `<c r="${ref}"${s}/>`
        : `<c r="${ref}"${s}><v>${Number(n)}</v></c>`;

    function setCell(xml, ref, make) {
        const re = cellRe(ref);
        const m = re.exec(xml);
        if (!m) throw new Error(`雛形にセル ${ref} がありません`);
        return xml.slice(0, m.index) + make(styleAttr(m[1])) + xml.slice(m.index + m[0].length);
    }

    function fillSheet(xml, d, isFirst) {
        let x = xml;
        x = setCell(x, 'I3', s => strCell('I3', s, d.station));
        x = setCell(x, 'A5', s => strCell('A5', s, `(${d.month})月`));
        x = setCell(x, 'I5', s => strCell('I5', s, d.manager));

        // 表の行の書式は雛形の21行目からもらう
        const tplRow = new RegExp(`<row r="${FIRST_ROW}"[^>]*>([\\s\\S]*?)</row>`).exec(x);
        let styles = FALLBACK_STYLES.map(n => ` s="${n}"`);
        if (tplRow) {
            const got = COLS.map(c => {
                const m = new RegExp(`<c r="${c}${FIRST_ROW}"([^>]*?)(?:/>|>)`).exec(tplRow[1]);
                return m ? styleAttr(m[1]) : null;
            });
            if (got.every(Boolean)) styles = got;
        }

        // 雛形の21行目以降は捨てて作り直す
        x = x.replace(/<row r="(\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g, (m, r) => (+r >= FIRST_ROW ? '' : m));
        const rows = d.rows || [];
        const lastRow = FIRST_ROW + rows.length - 1;
        const num = v => (v === '' || v == null || isNaN(Number(v))) ? null : Number(v);
        const blankIfZero = v => (v ? v : null); // 入庫・使用・廃棄は 0 なら空欄（手書きの表と同じ）
        const rowsXml = rows.map((r, i) => {
            const R = FIRST_ROW + i;
            const [p, inn, use, disp, st] = (r.values || []).map(num);
            const cells = COLS.map((c, k) => {
                const ref = c + R;
                const s = styles[k];
                switch (c) {
                    case 'A': return strCell(ref, s, r.label);
                    case 'E': return numCell(ref, s, p ?? 0);
                    case 'G': return numCell(ref, s, blankIfZero(inn));
                    case 'I': return numCell(ref, s, blankIfZero(use));
                    case 'K': return numCell(ref, s, blankIfZero(disp));
                    case 'M': return numCell(ref, s, st ?? 0);
                    default: return `<c r="${ref}"${s}/>`;
                }
            }).join('');
            return `<row r="${R}" spans="1:15" ht="21.95" customHeight="1">${cells}</row>`;
        }).join('');
        x = x.replace('</sheetData>', rowsXml + '</sheetData>');

        // セルの結合も21行目以降は作り直す
        x = x.replace(/<mergeCells[^>]*>([\s\S]*?)<\/mergeCells>/, (m, inner) => {
            const keep = (inner.match(/<mergeCell ref="[^"]+"\/>/g) || [])
                .filter(mc => +/ref="[A-Z]+(\d+)/.exec(mc)[1] < FIRST_ROW);
            const add = [];
            for (let R = FIRST_ROW; R <= lastRow; R++) for (const [a, b] of ROW_MERGES) add.push(`<mergeCell ref="${a}${R}:${b}${R}"/>`);
            const all = keep.concat(add);
            return `<mergeCells count="${all.length}">${all.join('')}</mergeCells>`;
        });

        x = x.replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="A1:O${Math.max(lastRow, FIRST_ROW - 1)}"/>`);

        // 行を足しても1ページに収める
        if (!/<pageSetUpPr/.test(x)) {
            if (/<sheetPr[^>]*\/>/.test(x)) x = x.replace(/<sheetPr([^>]*)\/>/, '<sheetPr$1><pageSetUpPr fitToPage="1"/></sheetPr>');
            else if (/<sheetPr[^>]*>/.test(x)) x = x.replace(/(<sheetPr[^>]*>)/, '$1<pageSetUpPr fitToPage="1"/>');
            else x = x.replace(/(<dimension )/, '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>$1');
        }
        x = x.replace(/<pageSetup ([^>]*?)\/>/, (m, a) => `<pageSetup ${a.replace(/\s*fitTo(Width|Height)="\d+"/g, '')} fitToWidth="1" fitToHeight="1"/>`);

        // 開いたときに左上から見えるようにする
        x = x.replace(/<sheetView ([^>]*?)>/, (m, a) => {
            const rest = a.replace(/\s*topLeftCell="[^"]*"/, '').replace(/\s*tabSelected="1"/, '').trim();
            return `<sheetView ${isFirst ? 'tabSelected="1" ' : ''}${rest}>`;
        });
        x = x.replace(/<selection [^>]*\/>/, '<selection activeCell="A1" sqref="A1"/>');
        return x;
    }

    // 確認項目の赤丸を、適（true）なら L〜M 列、否（false）なら N〜O 列に置く
    function fillDrawing(xml, checks) {
        return xml.replace(/<xdr:twoCellAnchor[\s\S]*?<\/xdr:twoCellAnchor>/g, a => {
            const m = /<xdr:from><xdr:col>\d+<\/xdr:col><xdr:colOff>-?\d+<\/xdr:colOff><xdr:row>(\d+)<\/xdr:row>/.exec(a);
            if (!m) return a;
            const idx = +m[1] - CHECK_FIRST_ROW0;
            if (!(idx >= 0 && idx < 9)) return a;
            const [c1, c2] = checks[idx] === false ? COL_NG : COL_OK;
            return a.replace(/(<xdr:from><xdr:col>)\d+(<\/xdr:col>)/, `$1${c1}$2`)
                .replace(/(<xdr:to><xdr:col>)\d+(<\/xdr:col>)/, `$1${c2}$2`);
        });
    }

    function sheetNames(list) {
        const used = new Set();
        return list.map(raw => {
            let base = String(raw || 'シート').replace(/[\[\]:*?\/\\]/g, '').slice(0, 28) || 'シート';
            let name = base, n = 2;
            while (used.has(name)) name = `${base}(${n++})`;
            used.add(name);
            return name;
        });
    }

    // sheets: [{ sheetName, station, month, manager, checks: [true/false ×9], rows: [{ label, values: [前月,入庫,使用,廃棄,在庫] }] }]
    // 戻り値: .xlsx の中身（Uint8Array）
    async function buildWorkbook(templateBytes, sheets) {
        if (!sheets || !sheets.length) throw new Error('出力するシートがありません');
        const { files, order } = await unzip(templateBytes instanceof Uint8Array ? templateBytes : new Uint8Array(templateBytes));
        const text = n => {
            if (!files.has(n)) throw new Error(`雛形に ${n} がありません`);
            return dec.decode(files.get(n));
        };
        const sheetTpl = text('xl/worksheets/sheet1.xml');
        const drawTpl = text('xl/drawings/drawing1.xml');
        const sheetRelsTpl = text('xl/worksheets/_rels/sheet1.xml.rels');
        const names = sheetNames(sheets.map(s => s.sheetName || '新様式'));

        const out = new Map();
        for (const n of order) if (!/^xl\/(worksheets|drawings)\//.test(n)) out.set(n, files.get(n));

        sheets.forEach((d, i) => {
            const k = i + 1;
            out.set(`xl/worksheets/sheet${k}.xml`, fillSheet(sheetTpl, d, i === 0));
            out.set(`xl/worksheets/_rels/sheet${k}.xml.rels`, sheetRelsTpl.replace(/drawing\d+\.xml/, `drawing${k}.xml`));
            out.set(`xl/drawings/drawing${k}.xml`, fillDrawing(drawTpl, d.checks || []));
        });

        let wb = text('xl/workbook.xml');
        wb = wb.replace(/<sheets>[\s\S]*?<\/sheets>/,
            `<sheets>${names.map((nm, i) => `<sheet name="${escXml(nm)}" sheetId="${i + 1}" r:id="rIdS${i + 1}"/>`).join('')}</sheets>`);
        const areas = names.map((nm, i) => {
            const last = Math.max(FIRST_ROW - 1 + (sheets[i].rows || []).length, FIRST_ROW - 1);
            return `<definedName name="_xlnm.Print_Area" localSheetId="${i}">'${escXml(nm.replace(/'/g, "''"))}'!$A$1:$O$${last}</definedName>`;
        }).join('');
        wb = /<definedNames>/.test(wb)
            ? wb.replace(/<definedNames>[\s\S]*?<\/definedNames>/, `<definedNames>${areas}</definedNames>`)
            : wb.replace('</sheets>', `</sheets><definedNames>${areas}</definedNames>`);
        wb = wb.replace(/<workbookView ([^>]*?)\/>/, (m, a) => `<workbookView ${a.replace(/\s*(activeTab|firstSheet)="\d+"/g, '')}/>`);
        out.set('xl/workbook.xml', wb);

        let rels = text('xl/_rels/workbook.xml.rels');
        rels = rels.replace(/<Relationship [^>]*relationships\/worksheet"[^>]*\/>/g, '');
        rels = rels.replace('</Relationships>', names.map((_, i) =>
            `<Relationship Id="rIdS${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') + '</Relationships>');
        out.set('xl/_rels/workbook.xml.rels', rels);

        let ct = text('[Content_Types].xml');
        ct = ct.replace(/<Override PartName="\/xl\/(worksheets\/sheet|drawings\/drawing)\d+\.xml"[^>]*\/>/g, '');
        ct = ct.replace('</Types>', names.map((_, i) =>
            `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
            + `<Override PartName="/xl/drawings/drawing${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`).join('') + '</Types>');
        out.set('[Content_Types].xml', ct);

        if (files.has('docProps/app.xml')) {
            const titles = [...names, ...names.map(n => `${n}!Print_Area`)];
            const app = text('docProps/app.xml')
                .replace(/<HeadingPairs>[\s\S]*?<\/HeadingPairs>/, `<HeadingPairs><vt:vector size="4" baseType="variant"><vt:variant><vt:lpstr>ワークシート</vt:lpstr></vt:variant><vt:variant><vt:i4>${names.length}</vt:i4></vt:variant><vt:variant><vt:lpstr>名前付き一覧</vt:lpstr></vt:variant><vt:variant><vt:i4>${names.length}</vt:i4></vt:variant></vt:vector></HeadingPairs>`)
                .replace(/<TitlesOfParts>[\s\S]*?<\/TitlesOfParts>/, `<TitlesOfParts><vt:vector size="${titles.length}" baseType="lpstr">${titles.map(t => `<vt:lpstr>${escXml(t)}</vt:lpstr>`).join('')}</vt:vector></TitlesOfParts>`);
            out.set('docProps/app.xml', app);
        }
        if (files.has('xl/sharedStrings.xml')) {
            // 参照数(count)は書き換えで変わるので外す（省略可能な属性）
            out.set('xl/sharedStrings.xml', text('xl/sharedStrings.xml').replace(/(<sst[^>]*?)\s+count="\d+"/, '$1'));
        }
        if (files.has('docProps/core.xml')) {
            const stamp = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
            out.set('docProps/core.xml', text('docProps/core.xml')
                .replace(/(<dcterms:modified[^>]*>)[^<]*(<\/dcterms:modified>)/, `$1${stamp}$2`));
        }

        const names2 = [...out.keys()];
        const first = ['[Content_Types].xml', '_rels/.rels'];
        const ordered = [...first.filter(n => out.has(n)), ...names2.filter(n => !first.includes(n))];
        return zip(ordered.map(n => ({ name: n, data: out.get(n) })));
    }

    return { buildWorkbook, unzip, zip, fillSheet, fillDrawing };
});
