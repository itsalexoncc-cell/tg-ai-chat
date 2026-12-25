/* Генератор документов на клиенте (без внешних зависимостей):
   Поддерживаемые форматы: .docx, .pdf, .txt, .pages (Apple Pages).
   Используется после получения структурированного JSON от модели. */
(function (root) {
  "use strict";

  const DOC_FORMATS = {
    docx: { ext: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", label: "DOCX" },
    pdf: { ext: "pdf", mime: "application/pdf", label: "PDF" },
    txt: { ext: "txt", mime: "text/plain;charset=utf-8", label: "TXT" },
    pages: { ext: "pages", mime: "application/vnd.apple.pages", label: "Pages" }
  };

  function detectDocFormat(text) {
    const t = String(text || "").toLowerCase();
    if (/\b(\.?pages|apple\s+pages|эппл\s+пейджес)\b/.test(t)) return "pages";
    if (/\b(\.?pdf|пдф)\b/.test(t)) return "pdf";
    if (/\b(\.?txt|текстов\w*\s+файл)\b/.test(t)) return "txt";
    return "docx";
  }

  function buildDocSystemPrompt(preferredFormat) {
    const fmt = DOC_FORMATS[preferredFormat] ? preferredFormat : "docx";
    return [
      "Ты — профессиональный составитель официальных и деловых документов.",
      "Верни ТОЛЬКО валидный JSON без markdown-разметки, без пояснений до или после JSON.",
      "Схема JSON:",
      "{",
      '  "filename": "latinskoe_imya_fayla_bez_rasshireniya",',
      '  "format": "' + fmt + '",',
      '  "title": "ЗАГОЛОВОК ДОКУМЕНТА (например, ЗАЯВЛЕНИЕ / ЖАЛОБА / ДОГОВОР)",',
      '  "subtitle": "Необязательный подзаголовок",',
      '  "header_right": ["Строка 1 шапки (кому)", "Строка 2 шапки", "от ФИО / заявителя"],',
      '  "city": "г. Москва (если уместно, иначе пустая строка)",',
      '  "date": "ДД.ММ.ГГГГ (если уместно, иначе пустая строка)",',
      '  "sections": [',
      '    { "heading": "Необязательный подзаголовок раздела", "paragraphs": ["Абзац 1", "Абзац 2"], "bullets": ["Пункт списка (если нужен)"] }',
      "  ],",
      '  "signature": { "role": "Заявитель", "name": "ФИО / Подпись", "date": "" },',
      '  "summary": "Краткое 1-2 предложения для чата о том, какой документ подготовлен."',
      "}",
      "Требования: грамотный официальный стиль, корректная структура, все реквизиты аккуратно заполнены (если пользователь не указал конкретные данные — используй аккуратные плейсхолдеры вроде [ФИО], [Адрес])."
    ].join("\n");
  }

  function sanitizeFilename(name, fallback) {
    const s = String(name || "")
      .replace(/\.(docx|pdf|txt|pages)$/i, "")
      .replace(/[^\wа-яА-ЯёЁ\-\s]/g, "")
      .trim()
      .replace(/\s+/g, "_")
      .slice(0, 48);
    return s || fallback || "document";
  }

  function normDocObject(obj, fallbackPrompt, forcedFormat) {
    const d = (obj && typeof obj === "object") ? obj : {};
    const fmt = DOC_FORMATS[forcedFormat] ? forcedFormat : (DOC_FORMATS[String(d.format || "").toLowerCase()] ? String(d.format).toLowerCase() : detectDocFormat(fallbackPrompt));
    const headerRight = Array.isArray(d.header_right)
      ? d.header_right.map(x => String(x || "").trim()).filter(Boolean)
      : (typeof d.header_right === "string" ? d.header_right.split(/\n+/).map(x => x.trim()).filter(Boolean) : []);
    let sections = [];
    if (Array.isArray(d.sections) && d.sections.length) {
      sections = d.sections.map(sec => {
        if (!sec || typeof sec !== "object") return { heading: "", paragraphs: [String(sec || "")], bullets: [] };
        const paragraphs = Array.isArray(sec.paragraphs)
          ? sec.paragraphs.map(p => String(p || "").trim()).filter(Boolean)
          : (typeof sec.text === "string" ? sec.text.split(/\n{2,}/).map(p => p.trim()).filter(Boolean) : []);
        const bullets = Array.isArray(sec.bullets)
          ? sec.bullets.map(b => String(b || "").trim()).filter(Boolean)
          : [];
        return {
          heading: String(sec.heading || "").trim(),
          paragraphs,
          bullets
        };
      }).filter(s => s.heading || s.paragraphs.length || s.bullets.length);
    }
    const sigRaw = d.signature && typeof d.signature === "object" ? d.signature : null;
    const signature = sigRaw ? {
      role: String(sigRaw.role || "").trim(),
      name: String(sigRaw.name || "").trim(),
      date: String(sigRaw.date || "").trim()
    } : null;

    return {
      filename: sanitizeFilename(d.filename || d.title, "document"),
      format: fmt,
      title: String(d.title || "ДОКУМЕНТ").trim(),
      subtitle: String(d.subtitle || "").trim(),
      header_right: headerRight,
      city: String(d.city || "").trim(),
      date: String(d.date || "").trim(),
      sections,
      signature: signature && (signature.role || signature.name || signature.date) ? signature : null,
      summary: String(d.summary || "").trim()
    };
  }

  function parseDocJson(rawText, fallbackPrompt, forcedFormat) {
    const raw = String(rawText || "").trim();
    const candidates = [raw];
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence && fence[1]) candidates.unshift(fence[1].trim());
    const i1 = raw.indexOf("{");
    const i2 = raw.lastIndexOf("}");
    if (i1 >= 0 && i2 > i1) candidates.push(raw.slice(i1, i2 + 1));

    for (const c of candidates) {
      try {
        const parsed = JSON.parse(c);
        if (parsed && typeof parsed === "object" && (parsed.title || parsed.sections)) {
          return normDocObject(parsed, fallbackPrompt, forcedFormat);
        }
      } catch {}
    }

    // Fallback: если модель вернула обычный текст без JSON
    const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const title = lines.length ? lines[0].replace(/^#+\s*/, "").slice(0, 120) : "ДОКУМЕНТ";
    const body = lines.length > 1 ? lines.slice(1) : [raw || String(fallbackPrompt || "Документ")];
    return normDocObject({
      filename: "document",
      title,
      sections: [{ heading: "", paragraphs: body, bullets: [] }],
      summary: "Документ сформирован и готов к скачиванию."
    }, fallbackPrompt, forcedFormat);
  }

  /* ---------- UTF-8 & Minimal ZIP (Store mode, CRC32) ---------- */
  const _te = new TextEncoder();
  function utf8(str) {
    return _te.encode(String(str || ""));
  }

  const CRC_TABLE = (function () {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function u16(v) { return [v & 0xff, (v >>> 8) & 0xff]; }
  function u32(v) { return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]; }

  function buildZip(entries) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const e of entries) {
      const nameBytes = utf8(e.name);
      const dataBytes = e.data instanceof Uint8Array ? e.data : utf8(e.data);
      const crc = crc32(dataBytes);
      const len = dataBytes.length;

      const local = new Uint8Array(30 + nameBytes.length + len);
      local.set([
        0x50, 0x4b, 0x03, 0x04,
        20, 0,
        0x00, 0x08, // UTF-8 flag
        0, 0,       // store (no compression)
        0, 0, 0, 0,
        ...u32(crc),
        ...u32(len),
        ...u32(len),
        ...u16(nameBytes.length),
        0, 0
      ], 0);
      local.set(nameBytes, 30);
      local.set(dataBytes, 30 + nameBytes.length);
      localParts.push(local);

      const central = new Uint8Array(46 + nameBytes.length);
      central.set([
        0x50, 0x4b, 0x01, 0x02,
        20, 0, 20, 0,
        0x00, 0x08,
        0, 0,
        0, 0, 0, 0,
        ...u32(crc),
        ...u32(len),
        ...u32(len),
        ...u16(nameBytes.length),
        0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0,
        ...u32(offset)
      ], 0);
      central.set(nameBytes, 46);
      centralParts.push(central);
      offset += local.length;
    }

    let centralSize = 0;
    for (const c of centralParts) centralSize += c.length;

    const eocd = new Uint8Array(22);
    eocd.set([
      0x50, 0x4b, 0x05, 0x06,
      0, 0, 0, 0,
      ...u16(entries.length),
      ...u16(entries.length),
      ...u32(centralSize),
      ...u32(offset),
      0, 0
    ], 0);

    const total = offset + centralSize + eocd.length;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const l of localParts) { out.set(l, pos); pos += l.length; }
    for (const c of centralParts) { out.set(c, pos); pos += c.length; }
    out.set(eocd, pos);
    return out;
  }

  function xmlEsc(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  /* ---------- .TXT ---------- */
  function buildTxtBytes(doc) {
    const lines = [];
    if (doc.header_right.length) {
      for (const h of doc.header_right) lines.push("                                        " + h);
      lines.push("");
    }
    if (doc.city || doc.date) {
      lines.push([doc.city, doc.date].filter(Boolean).join(" — "));
      lines.push("");
    }
    lines.push(doc.title.toUpperCase());
    if (doc.subtitle) lines.push(doc.subtitle);
    lines.push("");
    for (const sec of doc.sections) {
      if (sec.heading) {
        lines.push(sec.heading);
      }
      for (const p of sec.paragraphs) {
        lines.push("    " + p);
        lines.push("");
      }
      for (const b of sec.bullets) {
        lines.push("  • " + b);
      }
      if (sec.bullets.length) lines.push("");
    }
    if (doc.signature) {
      lines.push("");
      const sigParts = [doc.signature.role, doc.signature.name, doc.signature.date].filter(Boolean);
      lines.push(sigParts.join("  /  "));
    }
    return utf8(lines.join("\n").trim() + "\n");
  }

  /* ---------- .DOCX (OpenXML) ---------- */
  function docxPara(text, opts) {
    const o = opts || {};
    const align = o.align ? `<w:jc w:val="${o.align}"/>` : "";
    const spBefore = o.before != null ? ` w:before="${o.before}"` : "";
    const spAfter = o.after != null ? ` w:after="${o.after}"` : ' w:after="120"';
    const line = ` w:line="276" w:lineRule="auto"`;
    const ind = o.indentLeft ? `<w:ind w:left="${o.indentLeft}"/>` : (o.firstLine ? `<w:ind w:firstLine="${o.firstLine}"/>` : "");
    const pPr = `<w:pPr>${align}<w:spacing${spBefore}${spAfter}${line}/>${ind}</w:pPr>`;
    const sz = o.size || 24; // 12pt = 24 half-points
    const bold = o.bold ? "<w:b/>" : "";
    const color = o.color ? `<w:color w:val="${o.color}"/>` : "";
    const rPr = `<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>${bold}${color}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr>`;
    return `<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r></w:p>`;
  }

  function buildDocxBytes(doc) {
    const body = [];
    if (doc.header_right.length) {
      for (const h of doc.header_right) {
        body.push(docxPara(h, { align: "right", indentLeft: 4500, after: 40, size: 22 }));
      }
      body.push(docxPara("", { after: 180 }));
    }
    if (doc.city || doc.date) {
      body.push(docxPara([doc.city, doc.date].filter(Boolean).join("    "), { align: "left", after: 180, size: 22, color: "444444" }));
    }
    body.push(docxPara(doc.title, { align: "center", bold: true, size: 28, before: 120, after: doc.subtitle ? 60 : 200 }));
    if (doc.subtitle) {
      body.push(docxPara(doc.subtitle, { align: "center", size: 22, color: "555555", after: 200 }));
    }
    for (const sec of doc.sections) {
      if (sec.heading) {
        body.push(docxPara(sec.heading, { align: "left", bold: true, size: 24, before: 160, after: 80 }));
      }
      for (const p of sec.paragraphs) {
        body.push(docxPara(p, { align: "both", firstLine: 708, after: 120, size: 24 }));
      }
      for (const b of sec.bullets) {
        body.push(docxPara("•  " + b, { align: "both", indentLeft: 708, after: 80, size: 24 }));
      }
    }
    if (doc.signature) {
      body.push(docxPara("", { after: 200 }));
      const left = [doc.signature.role, doc.signature.date].filter(Boolean).join(" • ");
      const right = doc.signature.name ? "__________________  " + doc.signature.name : "__________________";
      body.push(docxPara(left ? (left + "        " + right) : right, { align: "right", after: 80, size: 22 }));
    }

    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${body.join("\n    ")}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1701" w:header="708" w:footer="708" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

    const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

    return buildZip([
      { name: "[Content_Types].xml", data: contentTypes },
      { name: "_rels/.rels", data: rels },
      { name: "word/document.xml", data: documentXml }
    ]);
  }

  /* ---------- .PDF (Multi-page A4 via Canvas JPEG -> PDF 1.4, full Cyrillic support) ---------- */
  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function wrapCanvasText(ctx, text, maxWidth) {
    const words = String(text || "").split(/\s+/);
    const lines = [];
    let cur = "";
    for (const w of words) {
      const next = cur ? (cur + " " + w) : w;
      if (ctx.measureText(next).width > maxWidth && cur) {
        lines.push(cur);
        cur = w;
      } else {
        cur = next;
      }
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [""];
  }

  function renderDocPagesToJpeg(doc) {
    if (typeof document === "undefined" || !document.createElement) return [];
    const W = 1240;
    const H = 1754;
    const mLeft = 150;
    const mRight = 95;
    const mTop = 120;
    const mBottom = 120;
    const maxW = W - mLeft - mRight;

    const pages = [];
    let canvas, ctx, y;
    const newPage = () => {
      canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#111111";
      y = mTop;
      pages.push(canvas);
    };
    const ensureSpace = (need) => {
      if (y + need > H - mBottom) newPage();
    };

    newPage();

    if (doc.header_right.length) {
      ctx.font = "26px Georgia, 'Times New Roman', serif";
      ctx.fillStyle = "#222222";
      const hMax = Math.round(maxW * 0.55);
      for (const h of doc.header_right) {
        const lines = wrapCanvasText(ctx, h, hMax);
        for (const ln of lines) {
          ensureSpace(36);
          const tw = ctx.measureText(ln).width;
          ctx.fillText(ln, W - mRight - tw, y);
          y += 34;
        }
      }
      y += 36;
    }

    if (doc.city || doc.date) {
      ctx.font = "24px Georgia, 'Times New Roman', serif";
      ctx.fillStyle = "#444444";
      ensureSpace(38);
      ctx.fillText([doc.city, doc.date].filter(Boolean).join("    "), mLeft, y);
      y += 42;
    }

    ctx.font = "bold 36px Georgia, 'Times New Roman', serif";
    ctx.fillStyle = "#000000";
    for (const ln of wrapCanvasText(ctx, doc.title, maxW)) {
      ensureSpace(50);
      const tw = ctx.measureText(ln).width;
      ctx.fillText(ln, mLeft + Math.max(0, (maxW - tw) / 2), y);
      y += 48;
    }
    if (doc.subtitle) {
      ctx.font = "26px Georgia, 'Times New Roman', serif";
      ctx.fillStyle = "#555555";
      for (const ln of wrapCanvasText(ctx, doc.subtitle, maxW)) {
        ensureSpace(38);
        const tw = ctx.measureText(ln).width;
        ctx.fillText(ln, mLeft + Math.max(0, (maxW - tw) / 2), y);
        y += 36;
      }
    }
    y += 28;

    for (const sec of doc.sections) {
      if (sec.heading) {
        ctx.font = "bold 28px Georgia, 'Times New Roman', serif";
        ctx.fillStyle = "#111111";
        y += 14;
        for (const ln of wrapCanvasText(ctx, sec.heading, maxW)) {
          ensureSpace(40);
          ctx.fillText(ln, mLeft, y);
          y += 38;
        }
        y += 6;
      }
      ctx.font = "26px Georgia, 'Times New Roman', serif";
      ctx.fillStyle = "#111111";
      for (const p of sec.paragraphs) {
        const lines = wrapCanvasText(ctx, "    " + p, maxW);
        for (const ln of lines) {
          ensureSpace(38);
          ctx.fillText(ln, mLeft, y);
          y += 36;
        }
        y += 14;
      }
      for (const b of sec.bullets) {
        const lines = wrapCanvasText(ctx, "•  " + b, maxW - 40);
        for (const ln of lines) {
          ensureSpace(38);
          ctx.fillText(ln, mLeft + 40, y);
          y += 36;
        }
        y += 8;
      }
    }

    if (doc.signature) {
      y += 40;
      ensureSpace(60);
      ctx.font = "26px Georgia, 'Times New Roman', serif";
      ctx.fillStyle = "#111111";
      const left = [doc.signature.role, doc.signature.date].filter(Boolean).join(" • ");
      const right = doc.signature.name ? "________________  " + doc.signature.name : "________________";
      if (left) ctx.fillText(left, mLeft, y);
      const rw = ctx.measureText(right).width;
      ctx.fillText(right, W - mRight - rw, y);
    }

    // Номера страниц, если больше 1 страницы
    if (pages.length > 1) {
      pages.forEach((cv, idx) => {
        const c2 = cv.getContext("2d");
        c2.font = "20px Georgia, serif";
        c2.fillStyle = "#777777";
        const label = (idx + 1) + " / " + pages.length;
        const tw = c2.measureText(label).width;
        c2.fillText(label, (W - tw) / 2, H - 55);
      });
    }

    return pages.map(cv => {
      const dataUrl = cv.toDataURL("image/jpeg", 0.9);
      const b64 = dataUrl.split(",")[1] || "";
      return { bytes: b64ToBytes(b64), width: W, height: H };
    });
  }

  function packJpegsIntoPdf(jpegPages) {
    const chunks = [];
    const offsets = [0];
    let len = 0;
    const pushStr = (s) => { const b = utf8(s); chunks.push(b); len += b.length; };
    const pushBytes = (b) => { chunks.push(b); len += b.length; };

    pushStr("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n");
    const n = jpegPages.length;
    // Object numbering: 1=Catalog, 2=Pages, per page i (0..n-1): img=3+i*3, content=4+i*3, page=5+i*3
    const pageIds = [];
    for (let i = 0; i < n; i++) pageIds.push(5 + i * 3);

    const startObj = (id) => { offsets[id] = len; pushStr(id + " 0 obj\n"); };

    startObj(1);
    pushStr("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

    startObj(2);
    pushStr("<< /Type /Pages /Kids [" + pageIds.map(id => id + " 0 R").join(" ") + "] /Count " + n + " >>\nendobj\n");

    for (let i = 0; i < n; i++) {
      const pg = jpegPages[i];
      const imgId = 3 + i * 3;
      const cntId = 4 + i * 3;
      const pgId = 5 + i * 3;

      startObj(imgId);
      pushStr(`<< /Type /XObject /Subtype /Image /Width ${pg.width} /Height ${pg.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.bytes.length} >>\nstream\n`);
      pushBytes(pg.bytes);
      pushStr("\nendstream\nendobj\n");

      const content = `q\n595.28 0 0 841.89 0 0 cm\n/Im${i} Do\nQ\n`;
      startObj(cntId);
      pushStr(`<< /Length ${content.length} >>\nstream\n${content}endstream\nendobj\n`);

      startObj(pgId);
      pushStr(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /Im${i} ${imgId} 0 R >> >> /Contents ${cntId} 0 R >>\nendobj\n`);
    }

    const xrefPos = len;
    const totalObjs = 2 + n * 3;
    pushStr(`xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`);
    for (let id = 1; id <= totalObjs; id++) {
      pushStr(String(offsets[id] || 0).padStart(10, "0") + " 00000 n \n");
    }
    pushStr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`);

    const out = new Uint8Array(len);
    let pos = 0;
    for (const c of chunks) { out.set(c, pos); pos += c.length; }
    return out;
  }

  function buildFallbackTextPdf(doc) {
    // Minimal PDF fallback for non-DOM environments
    const plain = (doc.title || "Document").replace(/[^\x20-\x7E]/g, "?");
    const stream = `BT /F1 14 Tf 50 760 Td (${plain.replace(/[()\\]/g, "")}) Tj ET`;
    const objs = [
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
      "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
      `5 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`
    ];
    let pdf = "%PDF-1.4\n";
    const offs = [0];
    for (const o of objs) { offs.push(pdf.length); pdf += o; }
    const xref = pdf.length;
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= objs.length; i++) pdf += String(offs[i]).padStart(10, "0") + " 00000 n \n";
    pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return utf8(pdf);
  }

  function buildPdfBytes(doc) {
    const jpegs = renderDocPagesToJpeg(doc);
    if (jpegs.length) return packJpegsIntoPdf(jpegs);
    return buildFallbackTextPdf(doc);
  }

  /* ---------- .PAGES (Apple Pages '09 ZIP package with index.xml + QuickLook/Preview.pdf) ---------- */
  function buildPagesBytes(doc) {
    const paras = [];
    for (const h of doc.header_right) paras.push(`<sf:p sf:style="SFWPParagraphStyle-Right">${xmlEsc(h)}<sf:br/></sf:p>`);
    if (doc.city || doc.date) paras.push(`<sf:p sf:style="SFWPParagraphStyle-Normal">${xmlEsc([doc.city, doc.date].filter(Boolean).join(" — "))}<sf:br/></sf:p>`);
    paras.push(`<sf:p sf:style="SFWPParagraphStyle-Title">${xmlEsc(doc.title)}<sf:br/></sf:p>`);
    if (doc.subtitle) paras.push(`<sf:p sf:style="SFWPParagraphStyle-Normal">${xmlEsc(doc.subtitle)}<sf:br/></sf:p>`);
    for (const sec of doc.sections) {
      if (sec.heading) paras.push(`<sf:p sf:style="SFWPParagraphStyle-Heading">${xmlEsc(sec.heading)}<sf:br/></sf:p>`);
      for (const p of sec.paragraphs) paras.push(`<sf:p sf:style="SFWPParagraphStyle-Normal">${xmlEsc(p)}<sf:br/></sf:p>`);
      for (const b of sec.bullets) paras.push(`<sf:p sf:style="SFWPParagraphStyle-Normal">• ${xmlEsc(b)}<sf:br/></sf:p>`);
    }
    if (doc.signature) {
      const sig = [doc.signature.role, doc.signature.name, doc.signature.date].filter(Boolean).join(" / ");
      paras.push(`<sf:p sf:style="SFWPParagraphStyle-Right">${xmlEsc(sig)}<sf:br/></sf:p>`);
    }

    const indexXml = `<?xml version="1.0" encoding="UTF-8"?>
<sl:document xmlns:sfa="http://developer.apple.com/namespaces/sfa" xmlns:sf="http://developer.apple.com/namespaces/sf" xmlns:sl="http://developer.apple.com/namespaces/sl" sl:version="92008102400">
  <sl:slprint-info sfa:ID="SLPrintInfo-0" sl:page-width="595" sl:page-height="842"/>
  <sf:text-storage sf:kind="body" sfa:ID="SFWPStorage-0">
    <sf:text-body>
      <sf:section sf:name="Chapter 1">
        <sf:layout>
          ${paras.join("\n          ")}
        </sf:layout>
      </sf:section>
    </sf:text-body>
  </sf:text-storage>
</sl:document>`;

    const previewPdf = buildPdfBytes(doc);
    return buildZip([
      { name: "index.xml", data: indexXml },
      { name: "QuickLook/Preview.pdf", data: previewPdf }
    ]);
  }

  function generateDocFile(docObj, forcedFormat) {
    const doc = normDocObject(docObj, "", forcedFormat);
    const fmt = DOC_FORMATS[doc.format] ? doc.format : "docx";
    const meta = DOC_FORMATS[fmt];
    let bytes;
    if (fmt === "pdf") bytes = buildPdfBytes(doc);
    else if (fmt === "txt") bytes = buildTxtBytes(doc);
    else if (fmt === "pages") bytes = buildPagesBytes(doc);
    else bytes = buildDocxBytes(doc);

    const name = sanitizeFilename(doc.filename, "document") + "." + meta.ext;
    const blob = typeof Blob !== "undefined" ? new Blob([bytes], { type: meta.mime }) : null;
    return { bytes, blob, mime: meta.mime, name, format: fmt, doc };
  }

  root.DocGen = {
    DOC_FORMATS,
    detectDocFormat,
    buildDocSystemPrompt,
    parseDocJson,
    buildTxtBytes,
    buildDocxBytes,
    buildPdfBytes,
    buildPagesBytes,
    generateDocFile
  };
})(typeof window !== "undefined" ? window : globalThis);
