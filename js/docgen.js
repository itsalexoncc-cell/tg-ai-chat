'use strict';
/* ==========================================================================
   Профессиональная генерация деловых документов (PDF / DOCX / TXT).

   Вход — структурированное описание документа (spec), которое возвращает модель:
   тип, заголовок, реквизиты, адресат, блоки (заголовки, абзацы, списки, таблицы,
   подписи, примечания) и приложения.

   Рендер выполняется на клиенте, чтобы использовать уже существующий механизм
   файлов приложения:
     • PDF  — jsPDF со встроенным PT Sans (корректная кириллица), поля, колонтитулы,
              нумерация страниц, аккуратные таблицы и защита подписи от разрыва;
     • DOCX — валидный OOXML со стилями, таблицами, колонтитулом и нумерацией;
     • TXT  — простой текст.
   ========================================================================== */
(function () {
  const FONT_DIR = 'assets/fonts/';
  const PAGE = { w: 210, h: 297 };
  const MARGIN = { left: 25, right: 15, top: 20, bottom: 20 };
  const CONTENT_W = PAGE.w - MARGIN.left - MARGIN.right;
  const CONTENT_H = PAGE.h - MARGIN.top - MARGIN.bottom;

  const fonts = { reg: null, bold: null };
  const MAX_BLOCKS = 400;
  const MAX_TABLE_ROWS = 300;

  const KINDS = ['statement', 'notice', 'contract', 'report', 'resume', 'letter', 'order', 'memo', 'generic'];

  /* ---------- утилиты ---------- */
  const str = (v, max) => String(v == null ? '' : v).replace(/\r\n?/g, '\n').trim().slice(0, max || 4000);
  const escXml = s => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

  function loadScriptUrl(url, timeout) {
    return new Promise(resolve => {
      const s = document.createElement('script');
      let done = false;
      const fin = ok => { if (done) return; done = true; resolve(ok); };
      s.src = url;
      s.async = true;
      s.onload = () => fin(true);
      s.onerror = () => fin(false);
      document.head.appendChild(s);
      setTimeout(() => fin(false), timeout || 15000);
    });
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || '').split(',')[1] || '');
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }

  async function loadFonts() {
    if (fonts.reg && fonts.bold) return fonts;
    const get = async name => {
      const r = await fetch(FONT_DIR + name, { cache: 'force-cache' });
      if (!r.ok) throw new Error('Не удалось загрузить шрифт ' + name);
      return blobToBase64(await r.blob());
    };
    const [reg, bold] = await Promise.all([get('pt-sans-regular.ttf'), get('pt-sans-bold.ttf')]);
    fonts.reg = reg;
    fonts.bold = bold;
    return fonts;
  }

  /* ---------- нормализация структуры ---------- */
  function normalizeBlock(b) {
    if (!b || typeof b !== 'object') return null;
    const t = String(b.type || '').toLowerCase();
    if (t === 'heading') {
      const text = str(b.text, 300);
      if (!text) return null;
      const level = Math.min(3, Math.max(1, Math.round(Number(b.level) || 1)));
      return { type: 'heading', level, text };
    }
    if (t === 'paragraph' || t === 'p' || t === 'text') {
      const text = str(b.text, 8000);
      if (!text) return null;
      const align = ['left', 'center', 'right', 'justify'].includes(b.align) ? b.align : 'justify';
      return { type: 'paragraph', text, align, bold: !!b.bold, italic: !!b.italic };
    }
    if (t === 'list') {
      const items = (Array.isArray(b.items) ? b.items : []).map(x => str(x, 1200)).filter(Boolean).slice(0, 80);
      if (!items.length) return null;
      return { type: 'list', ordered: !!b.ordered, items };
    }
    if (t === 'table') {
      const head = (Array.isArray(b.head) ? b.head : []).map(x => str(x, 200));
      const rows = (Array.isArray(b.rows) ? b.rows : [])
        .map(r => (Array.isArray(r) ? r : []).map(x => str(x, 600)))
        .filter(r => r.some(Boolean))
        .slice(0, MAX_TABLE_ROWS);
      if (!head.length && !rows.length) return null;
      const cols = Math.max(head.length, ...rows.map(r => r.length), 1);
      const widths = Array.isArray(b.widths) ? b.widths.map(Number).filter(n => n > 0) : null;
      return { type: 'table', head, rows, cols, widths: widths && widths.length === cols ? widths : null };
    }
    if (t === 'kv') {
      const rows = (Array.isArray(b.rows) ? b.rows : [])
        .map(r => (Array.isArray(r) ? [str(r[0], 200), str(r[1], 1200)] : null))
        .filter(r => r && (r[0] || r[1]))
        .slice(0, 60);
      if (!rows.length) return null;
      return { type: 'kv', rows };
    }
    if (t === 'note') {
      const text = str(b.text, 2000);
      return text ? { type: 'note', text } : null;
    }
    if (t === 'signature') {
      const side = x => (x && typeof x === 'object' ? { label: str(x.label, 120), value: str(x.value, 200) } : null);
      const left = side(b.left), right = side(b.right);
      if (!left && !right) return null;
      return { type: 'signature', left, right };
    }
    if (t === 'spacer') return { type: 'spacer' };
    if (t === 'pagebreak') return { type: 'pagebreak' };
    if (t === 'quote') {
      const text = str(b.text, 2000);
      return text ? { type: 'note', text } : null;
    }
    return null;
  }

  function normalize(raw) {
    const o = raw && typeof raw === 'object' ? raw : {};
    const blocks = (Array.isArray(o.blocks) ? o.blocks : []).map(normalizeBlock).filter(Boolean).slice(0, MAX_BLOCKS);
    const meta = (Array.isArray(o.meta) ? o.meta : [])
      .map(m => (m && typeof m === 'object' ? { label: str(m.label, 80), value: str(m.value, 200) } : null))
      .filter(m => m && (m.label || m.value))
      .slice(0, 12);
    const lines = v => (Array.isArray(v) ? v : (typeof v === 'string' ? [v] : []))
      .map(x => str(x, 300)).filter(Boolean).slice(0, 6);
    const spec = {
      kind: KINDS.includes(String(o.kind || '').toLowerCase()) ? String(o.kind).toLowerCase() : 'generic',
      title: str(o.title, 200),
      subtitle: str(o.subtitle, 200),
      meta,
      addressee: lines(o.addressee),
      from: lines(o.from),
      blocks,
      attachments: lines(o.attachments),
      footer: str(o.footer, 200)
    };
    if (!spec.title && blocks.length) {
      const h = blocks.find(b => b.type === 'heading');
      if (h) spec.title = h.text;
    }
    return spec;
  }

  /* ---------- разбор markdown в структуру (запасной путь) ---------- */
  function fromMarkdown(text, opts) {
    const o = opts || {};
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    let para = [];
    let list = null;
    const flushPara = () => {
      if (!para.length) return;
      const joined = para.join(' ').replace(/\s+/g, ' ').trim();
      if (joined) blocks.push({ type: 'paragraph', text: joined, align: 'justify' });
      para = [];
    };
    const flushList = () => {
      if (list && list.items.length) blocks.push(list);
      list = null;
    };
    const isSep = s => /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(s) && s.indexOf('-') >= 0;
    const cells = s => s.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(x => x.trim());

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const line = raw.replace(/\s+$/, '');
      if (!line.trim()) { flushPara(); flushList(); continue; }
      let m;
      if (/^\s*#{1,3}\s+/.test(line)) {
        flushPara(); flushList();
        m = /^\s*(#{1,3})\s+(.*)$/.exec(line);
        blocks.push({ type: 'heading', level: m[1].length, text: m[2].replace(/\*\*/g, '').trim() });
        continue;
      }
      if (/^\s*\|/.test(line) && i + 1 < lines.length && isSep(lines[i + 1])) {
        flushPara(); flushList();
        const head = cells(line);
        const rows = [];
        i += 2;
        while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(cells(lines[i])); i++; }
        i--;
        blocks.push({ type: 'table', head, rows });
        continue;
      }
      if ((m = /^\s*[-*•—]\s+(.*)$/.exec(line))) {
        flushPara();
        if (!list || list.ordered) { flushList(); list = { type: 'list', ordered: false, items: [] }; }
        list.items.push(m[1].replace(/\*\*/g, '').trim());
        continue;
      }
      if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) {
        flushPara();
        if (!list || !list.ordered) { flushList(); list = { type: 'list', ordered: true, items: [] }; }
        list.items.push(m[1].replace(/\*\*/g, '').trim());
        continue;
      }
      flushList();
      para.push(line.replace(/\*\*/g, '').replace(/^>\s?/, '').trim());
    }
    flushPara(); flushList();
    return normalize(Object.assign({ kind: 'generic', title: o.title || '', blocks }, o.spec || {}));
  }

  /* ---------- инструкция для модели ---------- */
  function prompt(prevSpec) {
    const schema = '{"kind":"statement|notice|contract|report|resume|letter|order|memo|generic","title":"...","subtitle":"...",' +
      '"meta":[{"label":"Исх. №","value":"..."}],"addressee":["Кому (должность, организация, ФИО)"],"from":["От кого (ФИО, адрес, телефон)"],' +
      '"blocks":[{"type":"heading","level":2,"text":"..."},{"type":"paragraph","text":"...","align":"justify"},' +
      '{"type":"list","ordered":true,"items":["..."]},{"type":"table","head":["..."],"rows":[["..."]],"widths":[20,50,30]},' +
      '{"type":"kv","rows":[["Поле","Значение"]]},{"type":"note","text":"..."},' +
      '{"type":"signature","left":{"label":"Директор","value":"____________ / И.И. Иванов"},"right":{"label":"Дата","value":"«__» ______ 2026 г."}},' +
      '{"type":"spacer"},{"type":"pagebreak"}],"attachments":["..."],"footer":"..."}';
    let out = 'Ты оформляешь профессиональный деловой документ на русском языке. ' +
      'Верни ТОЛЬКО валидный JSON описанной структуры, без markdown, без пояснений и без текста вокруг.\n' +
      'Структура: ' + schema + '\n' +
      'Правила:\n' +
      '— Подбери kind по смыслу запроса и построй реальную структуру документа: шапка, реквизиты, адресат, основная часть, подпись, дата, приложения.\n' +
      '— Никогда не выдумывай персональные данные (ФИО, адреса, номера, суммы). Если данных нет — оставь «____________» или «__».\n' +
      '— Дели текст на короткие абзацы; для перечислений используй list; для числовых данных — table с осмысленными заголовками.\n' +
      '— Для официальных писем и уведомлений заполняй addressee (кому) и from (от кого).\n' +
      '— В конце делового документа добавляй signature с местом для подписи и датой.\n' +
      '— Объём — по существу запроса, без «воды».';
    if (prevSpec && typeof prevSpec === 'object') {
      out += '\n\nЭто существующий документ. Если пользователь просит его изменить, верни ПОЛНЫЙ обновлённый JSON, ' +
        'сохранив тип, структуру и оформление, изменив только то, о чём просят:\n' + JSON.stringify(prevSpec).slice(0, 12000);
    }
    return out;
  }

  /* ---------- TXT ---------- */
  function toTxt(spec) {
    const s = normalize(spec);
    const out = [];
    const push = (t) => out.push(t);
    if (s.addressee.length) { s.addressee.forEach(a => push(a)); push(''); }
    if (s.from.length) { s.from.forEach(a => push(a)); push(''); }
    if (s.meta.length) { s.meta.forEach(m => push([m.label, m.value].filter(Boolean).join(': '))); push(''); }
    if (s.title) { push(s.title.toUpperCase()); }
    if (s.subtitle) push(s.subtitle);
    if (s.title || s.subtitle) push('');
    for (const b of s.blocks) {
      if (b.type === 'heading') { push(b.text.toUpperCase()); push(''); }
      else if (b.type === 'paragraph') { push(b.text); push(''); }
      else if (b.type === 'list') {
        b.items.forEach((it, i) => push((b.ordered ? (i + 1) + '. ' : '— ') + it));
        push('');
      } else if (b.type === 'table') {
        const cols = b.cols;
        const line = r => (r || []).concat(new Array(cols).fill('')).slice(0, cols).join(' | ');
        if (b.head.length) { push(line(b.head)); push(new Array(cols).fill('---').join(' | ')); }
        b.rows.forEach(r => push(line(r)));
        push('');
      } else if (b.type === 'kv') {
        b.rows.forEach(r => push(r[0] + ': ' + r[1]));
        push('');
      } else if (b.type === 'note') { push('Примечание: ' + b.text); push(''); }
      else if (b.type === 'signature') {
        const l = b.left ? [b.left.label, b.left.value].filter(Boolean).join(' ') : '';
        const r = b.right ? [b.right.label, b.right.value].filter(Boolean).join(' ') : '';
        push([l, r].filter(Boolean).join('                    '));
        push('');
      } else if (b.type === 'pagebreak') { push(''); push('— — —'); push(''); }
      else if (b.type === 'spacer') push('');
    }
    if (s.attachments.length) { push('Приложения:'); s.attachments.forEach(a => push('— ' + a)); push(''); }
    if (s.footer) push(s.footer);
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }

  /* ---------- PDF ---------- */
  async function ensureJsPdf() {
    if (!window.jspdf && typeof loadScriptUrl === 'function') {
      await loadScriptUrl('https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js', 15000);
    }
    if (!window.jspdf) throw new Error('PDF-библиотека недоступна');
    return window.jspdf.jsPDF;
  }

  function pdfMeasure(doc, text, size, bold) {
    doc.setFont('PTSans', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    return doc.getTextWidth(text);
  }

  function pdfWrap(doc, text, width, size, bold) {
    doc.setFont('PTSans', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    return doc.splitTextToSize(String(text || ''), width);
  }

  function pdfJustify(doc, line, x, y, width, size, bold) {
    doc.setFont('PTSans', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    const words = line.split(/\s+/).filter(Boolean);
    if (words.length < 2) { doc.text(line, x, y); return; }
    const wordsW = words.reduce((n, w) => n + doc.getTextWidth(w), 0);
    const gap = (width - wordsW) / (words.length - 1);
    let cx = x;
    words.forEach(w => { doc.text(w, cx, y); cx += doc.getTextWidth(w) + gap; });
  }

  async function toPdf(spec) {
    const jsPDF = await ensureJsPdf();
    const f = await loadFonts();
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    doc.addFileToVFS('PTSans-Regular.ttf', f.reg);
    doc.addFont('PTSans-Regular.ttf', 'PTSans', 'normal');
    doc.addFileToVFS('PTSans-Bold.ttf', f.bold);
    doc.addFont('PTSans-Bold.ttf', 'PTSans', 'bold');

    const s = normalize(spec);
    const left = MARGIN.left, right = PAGE.w - MARGIN.right;
    const bottom = PAGE.h - MARGIN.bottom;
    let y = MARGIN.top;

    const newPage = () => { doc.addPage(); y = MARGIN.top; };
    const need = h => { if (y + h > bottom) newPage(); };
    const line = (text, size, bold, opts) => {
      const o = opts || {};
      doc.setFont('PTSans', bold ? 'bold' : 'normal');
      doc.setFontSize(size);
      doc.setTextColor(o.color || 0, o.color || 0, o.color || 0);
      const lines = doc.splitTextToSize(String(text || ''), o.width || CONTENT_W);
      const lh = o.lh || size * 0.42 + 1.6;
      for (const ln of lines) {
        need(lh);
        if (o.align === 'center') doc.text(ln, PAGE.w / 2, y, { align: 'center' });
        else if (o.align === 'right') doc.text(ln, right, y, { align: 'right' });
        else doc.text(ln, o.x != null ? o.x : left, y);
        y += lh;
      }
    };
    const para = (text, size, bold, opts) => {
      const o = opts || {};
      const width = o.width || CONTENT_W;
      const lh = o.lh || size * 0.42 + 1.9;
      doc.setFont('PTSans', bold ? 'bold' : 'normal');
      doc.setFontSize(size);
      doc.setTextColor(0, 0, 0);
      const lines = doc.splitTextToSize(String(text || ''), width);
      for (let i = 0; i < lines.length; i++) {
        need(lh);
        const isLast = i === lines.length - 1;
        if (o.align === 'justify' && !isLast) pdfJustify(doc, lines[i], o.x != null ? o.x : left, y, width, size, bold);
        else doc.text(lines[i], o.x != null ? o.x : left, y);
        y += lh;
      }
    };

    /* шапка: реквизиты справа, адресат/от кого */
    if (s.meta.length) {
      for (const m of s.meta) {
        line([m.label, m.value].filter(Boolean).join(' '), 9.5, false, { align: 'right' });
      }
      y += 2;
    }
    if (s.addressee.length) {
      const w = CONTENT_W * 0.55;
      const x = right - w;
      for (const a of s.addressee) para(a, 10.5, false, { width: w, x, align: 'left', lh: 5 });
      y += 2;
    }
    if (s.from.length) {
      for (const a of s.from) line(a, 10.5, false);
      y += 2;
    }
    if (s.title) {
      y += 2;
      line(s.title.toUpperCase(), 15, true, { align: 'center', lh: 8 });
      if (s.subtitle) line(s.subtitle, 12, false, { align: 'center' });
      y += 3;
    }

    for (const b of s.blocks) {
      if (b.type === 'heading') {
        y += b.level === 1 ? 3 : 2;
        need(12);
        line(b.text, b.level === 1 ? 13 : (b.level === 2 ? 12 : 11.5), true, { lh: 7 });
        y += 1;
      } else if (b.type === 'paragraph') {
        para(b.text, 11.5, !!b.bold, { align: b.align });
        y += 1.5;
      } else if (b.type === 'list') {
        b.items.forEach((it, idx) => {
          const marker = b.ordered ? (idx + 1) + '.' : '—';
          const mw = 7;
          doc.setFont('PTSans', 'normal'); doc.setFontSize(11.5);
          const lines = doc.splitTextToSize(it, CONTENT_W - mw);
          lines.forEach((ln, i) => {
            need(6);
            if (i === 0) doc.text(marker, left, y);
            doc.text(ln, left + mw, y);
            y += 6;
          });
        });
        y += 1.5;
      } else if (b.type === 'kv') {
        const labelW = CONTENT_W * 0.36;
        for (const r of b.rows) {
          doc.setFont('PTSans', 'bold'); doc.setFontSize(11);
          const l1 = doc.splitTextToSize(r[0], labelW - 3);
          doc.setFont('PTSans', 'normal');
          const l2 = doc.splitTextToSize(r[1], CONTENT_W - labelW);
          const rows = Math.max(l1.length, l2.length);
          const h = rows * 5.4 + 1;
          need(h);
          doc.setFont('PTSans', 'bold'); doc.setFontSize(11);
          l1.forEach((ln, i) => doc.text(ln, left, y + i * 5.4));
          doc.setFont('PTSans', 'normal');
          l2.forEach((ln, i) => doc.text(ln, left + labelW, y + i * 5.4));
          y += h;
        }
        y += 2;
      } else if (b.type === 'table') {
        y += 1;
        const cols = b.cols;
        const total = CONTENT_W;
        let widths;
        if (b.widths) {
          const sum = b.widths.reduce((a, x) => a + x, 0) || 1;
          widths = b.widths.map(x => total * x / sum);
        } else widths = new Array(cols).fill(total / cols);
        const pad = 2;
        const drawRow = (cells, bold, fill) => {
          doc.setFont('PTSans', bold ? 'bold' : 'normal');
          doc.setFontSize(10);
          const wrapped = cells.map((c, i) => doc.splitTextToSize(String(c || ''), Math.max(6, widths[i] - pad * 2)));
          const rowsN = Math.max(1, ...wrapped.map(w => w.length));
          const h = rowsN * 4.8 + pad * 2;
          need(h + 2);
          let x = left;
          if (fill) {
            doc.setFillColor(240, 240, 242);
            doc.rect(left, y - 3.4, total, h, 'F');
          }
          doc.setDrawColor(150, 150, 150);
          doc.setLineWidth(0.2);
          for (let i = 0; i < cols; i++) {
            doc.rect(x, y - 3.4, widths[i], h);
            wrapped[i].forEach((ln, k) => doc.text(ln, x + pad, y + k * 4.8));
            x += widths[i];
          }
          y += h;
        };
        if (b.head.length) drawRow(b.head, true, true);
        b.rows.forEach(r => drawRow(r.concat(new Array(cols).fill('')).slice(0, cols), false, false));
        y += 3;
      } else if (b.type === 'note') {
        y += 1;
        const size = 10;
        doc.setFont('PTSans', 'normal'); doc.setFontSize(size);
        const lines = doc.splitTextToSize(b.text, CONTENT_W - 6);
        const h = lines.length * 4.6 + 5;
        need(h);
        doc.setDrawColor(200, 200, 200);
        doc.setLineWidth(0.6);
        doc.line(left, y - 3.2, left, y - 3.2 + h - 2);
        lines.forEach(ln => { doc.text(ln, left + 4, y); y += 4.6; });
        y += 3;
      } else if (b.type === 'signature') {
        y += 6;
        const h = 20;
        if (y + h > bottom) newPage();
        const colW = CONTENT_W / 2;
        const draw = (col, x) => {
          if (!col) return;
          doc.setFont('PTSans', 'normal'); doc.setFontSize(11);
          let cy = y;
          if (col.label) { doc.text(col.label, x, cy); cy += 5.6; }
          if (col.value) {
            const lines = doc.splitTextToSize(col.value, colW - 6);
            lines.forEach(ln => { doc.text(ln, x, cy); cy += 5.6; });
          }
        };
        draw(b.left, left);
        draw(b.right, left + colW);
        y += h;
      } else if (b.type === 'pagebreak') {
        newPage();
      } else if (b.type === 'spacer') {
        y += 4;
      }
    }

    if (s.attachments.length) {
      y += 4;
      need(12);
      line('Приложения:', 11, true);
      s.attachments.forEach((a, i) => line((i + 1) + '. ' + a, 11, false, { lh: 5.4 }));
    }
    if (s.footer) {
      y += 6;
      line(s.footer, 9, false, { color: 130, lh: 5 });
    }

    /* колонтитул с нумерацией */
    const total = doc.getNumberOfPages();
    for (let i = 1; i <= total; i++) {
      doc.setPage(i);
      doc.setFont('PTSans', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(120, 120, 120);
      doc.text('Стр. ' + i + ' из ' + total, PAGE.w / 2, PAGE.h - 10, { align: 'center' });
    }
    doc.setTextColor(0, 0, 0);
    return doc.output('blob');
  }

  /* ---------- DOCX ---------- */
  const DOCX_STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr>
<w:rFonts w:ascii="PT Sans" w:hAnsi="PT Sans" w:cs="PT Sans" w:eastAsia="PT Sans"/>
<w:sz w:val="23"/><w:szCs w:val="23"/><w:lang w:val="ru-RU"/>
</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/>
<w:pPr><w:jc w:val="center"/><w:spacing w:before="240" w:after="240"/></w:pPr>
<w:rPr><w:b/><w:sz w:val="32"/><w:caps/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:qFormat/>
<w:pPr><w:jc w:val="center"/><w:spacing w:after="240"/></w:pPr><w:rPr><w:sz w:val="26"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:qFormat/>
<w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr>
<w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:qFormat/>
<w:pPr><w:keepNext/><w:spacing w:before="200" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr>
<w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:qFormat/>
<w:pPr><w:keepNext/><w:spacing w:before="160" w:after="80"/><w:outlineLvl w:val="2"/></w:pPr>
<w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/>
<w:pPr><w:ind w:left="567" w:hanging="284"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Note"><w:name w:val="Note"/><w:basedOn w:val="Normal"/>
<w:pPr><w:ind w:left="284"/></w:pPr><w:rPr><w:i/><w:sz w:val="20"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/>
<w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:sz w:val="17"/></w:rPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/>
<w:tblPr><w:tblBorders>
<w:top w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>
<w:left w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>
<w:bottom w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>
<w:right w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>
<w:insideH w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>
<w:insideV w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>
</w:tblBorders><w:tblCellMar><w:top w:w="80" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
</w:styles>`;

  const DOCX_NUMBERING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="567" w:hanging="284"/></w:pPr></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="567" w:hanging="284"/></w:pPr></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

  function docxRun(text, opts) {
    const o = opts || {};
    const rpr = (o.bold ? '<w:b/>' : '') + (o.italic ? '<w:i/>' : '') + (o.size ? '<w:sz w:val="' + o.size + '"/>' : '');
    const parts = String(text || '').split('\n');
    return parts.map((p, i) => '<w:r>' + (rpr ? '<w:rPr>' + rpr + '</w:rPr>' : '') +
      (i ? '<w:br/>' : '') + '<w:t xml:space="preserve">' + escXml(p) + '</w:t></w:r>').join('');
  }

  function docxPara(text, opts) {
    const o = opts || {};
    let ppr = '';
    if (o.style) ppr += '<w:pStyle w:val="' + o.style + '"/>';
    if (o.numId) ppr += '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="' + o.numId + '"/></w:numPr>';
    if (o.align) ppr += '<w:jc w:val="' + o.align + '"/>';
    if (o.keepNext) ppr += '<w:keepNext/>';
    if (o.spacing) ppr += '<w:spacing w:after="' + o.spacing + '"/>';
    if (o.ind) ppr += '<w:ind w:left="' + o.ind + '"/>';
    return '<w:p>' + (ppr ? '<w:pPr>' + ppr + '</w:pPr>' : '') + docxRun(text, o) + '</w:p>';
  }

  function docxTable(block) {
    const cols = block.cols;
    const totalTw = 9350;
    let widths;
    if (block.widths) {
      const sum = block.widths.reduce((a, x) => a + x, 0) || 1;
      widths = block.widths.map(x => Math.round(totalTw * x / sum));
    } else widths = new Array(cols).fill(Math.round(totalTw / cols));
    const cell = (text, bold, w) => '<w:tc><w:tcPr><w:tcW w:w="' + w + '" w:type="dxa"/>' +
      (bold ? '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F4"/>' : '') + '</w:tcPr>' +
      docxPara(text, { bold, spacing: 0, size: 19 }) + '</w:tc>';
    const row = (cells, bold, header) => '<w:tr>' + (header ? '<w:trPr><w:tblHeader/></w:trPr>' : '') +
      cells.concat(new Array(cols).fill('')).slice(0, cols).map((c, i) => cell(c, bold, widths[i])).join('') + '</w:tr>';
    let xml = '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="' + totalTw + '" w:type="dxa"/>' +
      '<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>' + widths.map(w => '<w:gridCol w:w="' + w + '"/>').join('') + '</w:tblGrid>';
    if (block.head.length) xml += row(block.head, true, true);
    block.rows.forEach(r => { xml += row(r, false, false); });
    return xml + '</w:tbl>' + docxPara('', { spacing: 60 });
  }

  function docxSignature(block) {
    const side = col => col ? docxPara([col.label, col.value].filter(Boolean).join(' '), { spacing: 0 }) : docxPara('', { spacing: 0 });
    return '<w:tbl><w:tblPr><w:tblW w:w="9350" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="4675"/><w:gridCol w:w="4675"/></w:tblGrid><w:tr>' +
      '<w:tc><w:tcPr><w:tcW w:w="4675" w:type="dxa"/></w:tcPr>' + side(block.left) + '</w:tc>' +
      '<w:tc><w:tcPr><w:tcW w:w="4675" w:type="dxa"/></w:tcPr>' + side(block.right) + '</w:tc>' +
      '</w:tr></w:tbl>';
  }

  async function toDocx(spec) {
    if (!window.JSZip && typeof loadScriptUrl === 'function') {
      await loadScriptUrl('https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js', 15000);
    }
    if (!window.JSZip) throw new Error('DOCX-библиотека недоступна');
    const s = normalize(spec);
    const body = [];

    s.meta.forEach(m => body.push(docxPara([m.label, m.value].filter(Boolean).join(' '), { align: 'right', spacing: 40 })));
    s.addressee.forEach(a => body.push(docxPara(a, { align: 'left', ind: 4675, spacing: 40 })));
    s.from.forEach(a => body.push(docxPara(a, { align: 'left', spacing: 40 })));
    if (s.title) body.push(docxPara(s.title.toUpperCase(), { style: 'Title', bold: true }));
    if (s.subtitle) body.push(docxPara(s.subtitle, { style: 'Subtitle' }));

    for (const b of s.blocks) {
      if (b.type === 'heading') {
        body.push(docxPara(b.text, { style: b.level === 1 ? 'Heading1' : (b.level === 2 ? 'Heading2' : 'Heading3'), bold: true, keepNext: true }));
      } else if (b.type === 'paragraph') {
        body.push(docxPara(b.text, { align: b.align === 'justify' ? 'both' : (b.align || 'left'), bold: !!b.bold, italic: !!b.italic }));
      } else if (b.type === 'list') {
        b.items.forEach(it => body.push(docxPara(it, { style: 'ListParagraph', numId: b.ordered ? 2 : 1 })));
      } else if (b.type === 'table') {
        body.push(docxTable(b));
      } else if (b.type === 'kv') {
        b.rows.forEach(r => body.push(docxPara(r[0] + ': ' + r[1], { spacing: 40 })));
      } else if (b.type === 'note') {
        body.push(docxPara(b.text, { style: 'Note', italic: true }));
      } else if (b.type === 'signature') {
        body.push(docxSignature(b));
      } else if (b.type === 'pagebreak') {
        body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
      } else if (b.type === 'spacer') {
        body.push(docxPara('', { spacing: 120 }));
      }
    }
    if (s.attachments.length) {
      body.push(docxPara('Приложения:', { bold: true, keepNext: true }));
      s.attachments.forEach((a, i) => body.push(docxPara((i + 1) + '. ' + a, { spacing: 40 })));
    }
    if (s.footer) body.push(docxPara(s.footer, { size: 17, italic: true, align: 'left' }));

    const documentXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>' +
      body.join('') +
      '<w:sectPr><w:headerReference w:type="default" r:id="rId3"/><w:footerReference w:type="default" r:id="rId4"/>' +
      '<w:pgSz w:w="11906" w:h="16838"/>' +
      '<w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1418" w:header="708" w:footer="708" w:gutter="0"/>' +
      '<w:titlePg w:val="false"/></w:sectPr></w:body></w:document>';

    const headerXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      docxPara(s.title ? s.title.toUpperCase() : '', { size: 16, align: 'right', spacing: 0 }) + '</w:hdr>';

    const footerXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:p><w:pPr><w:pStyle w:val="Footer"/><w:jc w:val="center"/></w:pPr>' +
      '<w:r><w:rPr><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Стр. </w:t></w:r>' +
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>' +
      '<w:r><w:t xml:space="preserve"> из </w:t></w:r>' +
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> NUMPAGES </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>' +
      '</w:p></w:ftr>';

    const zip = new window.JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
      '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' +
      '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' +
      '</Types>');
    zip.folder('_rels').file('.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>');
    const word = zip.folder('word');
    word.file('document.xml', documentXml);
    word.file('styles.xml', DOCX_STYLES);
    word.file('numbering.xml', DOCX_NUMBERING);
    word.file('header1.xml', headerXml);
    word.file('footer1.xml', footerXml);
    word.folder('_rels').file('document.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>' +
      '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' +
      '</Relationships>');
    return zip.generateAsync({
      type: 'blob',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      compression: 'DEFLATE'
    });
  }

  /* ---------- единая точка рендера ---------- */
  async function render(format, spec) {
    const f = ['pdf', 'docx', 'txt'].includes(format) ? format : 'txt';
    if (f === 'pdf') return { blob: await toPdf(spec), ext: 'pdf', mime: 'application/pdf', kind: 'pdf' };
    if (f === 'docx') return {
      blob: await toDocx(spec),
      ext: 'docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      kind: 'text'
    };
    return { blob: new Blob([toTxt(spec)], { type: 'text/plain;charset=utf-8' }), ext: 'txt', mime: 'text/plain', kind: 'text' };
  }

  /* Достаёт JSON-структуру из ответа модели (в т.ч. из ```json блока) */
  function parseSpec(text) {
    let t = String(text || '').trim();
    if (!t) return null;
    const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
    if (fence) t = fence[1].trim();
    const a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    const raw = t.slice(a, b + 1);
    try {
      const j = JSON.parse(raw);
      if (!j || typeof j !== 'object') return null;
      if (!Array.isArray(j.blocks)) return null;
      return normalize(j);
    } catch { return null; }
  }

  window.DocGen = {
    normalize,
    fromMarkdown,
    prompt,
    toTxt,
    toPdf,
    toDocx,
    render,
    parseSpec,
    kinds: KINDS
  };
})();
