/**
 * Motor OCR en español (Tesseract.js v5) + detección visual de:
 * 1) Cliente en negrita en la parte superior izquierda (por grosor de trazo)
 * 2) Marcas de cruz (X / ✕ / + / tinta roja o azul) al final de cada línea
 */
(function (global) {
  'use strict';

  const END_CROSS_RE = /(?:^|[\s\-–—:|/(\[])(?:\[\s*[xX]\s*\]|\(\s*[xX]\s*\)|[✕✖✗✘×†+]|[xX]|NO\s*ENCONTRAD[OA]|FALTANTE|N\/E|S\/S|NO)\s*$/;
  const END_CROSS_CI_RE = /(?:^|[\s\-–—:|/(\[])(?:NO\s*ENCONTRAD[OA]|FALTANTE|N\/E|S\/S)\s*$/i;
  const LEAD_QTY_RE = /^(\d+(?:[.,]\d+)?)\s*(?:[xX×]\s*|\s+(?:u\.?|unid(?:ades|\.)?|un\.?|cajas?|cj\.?|paq\.?|bolsas?|litros?|lt?s?\.?|pzas?\.?|metros?|m\.?)\s+|\s+)(.+)$/i;
  const TRAIL_QTY_RE = /^(.*?)(?:\s+[-–—x]?\s*)(\d+(?:[.,]\d+)?)\s*(?:u\.?|unid\.?|un\.?|cj\.?|pzas?\.?)?$/i;

  function buildInkMasks(imgData, width, height, threshold) {
    const data = imgData.data;
    const total = width * height;
    const ink = new Uint8Array(total);
    const colorPen = new Uint8Array(total);

    for (let i = 0, p = 0; i < total; i++, p += 4) {
      const r = data[p], g = data[p + 1], b = data[p + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const isRed = r > 120 && r - g > 45 && r - b > 45;
      const isPen = sat > 55 && lum < 195;
      if (lum < threshold || isRed || isPen) ink[i] = 1;
      if (isRed || isPen) colorPen[i] = 1;
    }
    return { ink, colorPen };
  }

  function measureStrokeThickness(ink, width, bbox) {
    let runSum = 0;
    let runCount = 0;
    const x0 = Math.max(0, bbox.x0);
    const y0 = Math.max(0, bbox.y0);
    const x1 = Math.min(width - 1, bbox.x1);
    const y1 = bbox.y1;

    for (let y = y0; y <= y1; y++) {
      let run = 0;
      const row = y * width;
      for (let x = x0; x <= x1; x++) {
        if (ink[row + x]) {
          run++;
        } else if (run > 0) {
          runSum += run;
          runCount++;
          run = 0;
        }
      }
      if (run > 0) {
        runSum += run;
        runCount++;
      }
    }
    return runCount > 0 ? runSum / runCount : 1;
  }

  function scoreEndCrossMark(ink, colorPen, width, height, lineBbox, marginPct, sensitivity) {
    const y0 = Math.max(0, lineBbox.y0 - 4);
    const y1 = Math.min(height - 1, lineBbox.y1 + 4);
    const lineH = Math.max(8, y1 - y0 + 1);
    const rightLimit = Math.min(width - 1, Math.round(width * 0.98));
    const marginStart = Math.round(width * (marginPct / 100));
    const searchStart = Math.max(lineBbox.x0, Math.min(marginStart - Math.round(width * 0.06), lineBbox.x1 - Math.round(lineH * 1.4)));

    if (searchStart >= rightLimit) return { hasCross: false, score: 0, crossBox: null };

    // Perfil vertical en el margen derecho para aislar el último símbolo
    let rx0 = -1, rx1 = -1;
    const minGap = Math.max(5, Math.round(lineH * 0.25));
    let emptyRun = 0;
    for (let x = rightLimit; x >= searchStart; x--) {
      let hits = 0;
      for (let y = y0; y <= y1; y++) hits += ink[y * width + x];
      if (hits > 0) {
        if (rx1 === -1) rx1 = x;
        rx0 = x;
        emptyRun = 0;
      } else if (rx1 !== -1) {
        emptyRun++;
        if (emptyRun >= minGap) break;
      }
    }
    if (rx0 === -1 || rx1 === -1) return { hasCross: false, score: 0, crossBox: null };

    let ry0 = y1, ry1 = y0, inkTotal = 0, colorTotal = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = rx0; x <= rx1; x++) {
        const idx = y * width + x;
        if (ink[idx]) {
          if (y < ry0) ry0 = y;
          if (y > ry1) ry1 = y;
          inkTotal++;
          if (colorPen[idx]) colorTotal++;
        }
      }
    }

    const cw = rx1 - rx0 + 1;
    const ch = ry1 - ry0 + 1;
    const ratio = cw / Math.max(1, ch);
    if (cw < 5 || ch < 6 || ratio < 0.35 || ratio > 2.2) {
      return { hasCross: false, score: 0, crossBox: null };
    }

    const G = 16;
    const grid = new Uint8Array(G * G);
    let d1Hit = 0, d1Tot = 0, d2Hit = 0, d2Tot = 0, cHit = 0, cTot = 0, fill = 0;

    for (let gy = 0; gy < G; gy++) {
      const sy = Math.min(ry1, ry0 + Math.floor(((gy + 0.5) / G) * ch));
      for (let gx = 0; gx < G; gx++) {
        const sx = Math.min(rx1, rx0 + Math.floor(((gx + 0.5) / G) * cw));
        let hit = 0;
        for (let dy = 0; dy <= 1 && !hit; dy++) {
          for (let dx = 0; dx <= 1 && !hit; dx++) {
            const py = Math.min(ry1, sy + dy);
            const px = Math.min(rx1, sx + dx);
            if (ink[py * width + px]) hit = 1;
          }
        }
        grid[gy * G + gx] = hit;
        fill += hit;
        if (Math.abs(gx - gy) <= 2) { d1Tot++; d1Hit += hit; }
        if (Math.abs(gx + gy - (G - 1)) <= 2) { d2Tot++; d2Hit += hit; }
        if (gx >= 5 && gx <= 10 && gy >= 5 && gy <= 10) { cTot++; cHit += hit; }
      }
    }

    const corners = [[0, 0, 5, 5], [11, 0, 15, 5], [0, 11, 5, 15], [11, 11, 15, 15]];
    let cornersHit = 0;
    for (const [cx0, cy0, cx1, cy1] of corners) {
      let s = 0;
      for (let gy = cy0; gy <= cy1; gy++) {
        for (let gx = cx0; gx <= cx1; gx++) s += grid[gy * G + gx];
      }
      if (s >= 2) cornersHit++;
    }

    const d1 = d1Hit / Math.max(1, d1Tot);
    const d2 = d2Hit / Math.max(1, d2Tot);
    const ctr = cHit / Math.max(1, cTot);
    const colorRatio = colorTotal / Math.max(1, inkTotal);
    const fillRatio = fill / (G * G);

    const rawScore =
      (Math.min(d1, d2) * 0.65 + ((d1 + d2) / 2) * 0.35) * 1.15 +
      ctr * 0.45 +
      (cornersHit / 4) * 0.55 +
      (colorRatio > 0.25 ? 0.38 : 0) -
      (fillRatio > 0.72 ? 0.45 : 0);

    const score = Math.max(0, Math.min(1, rawScore / 1.45));
    const cutoff = 1 - (sensitivity / 100) * 0.68;
    const hasCross = score >= cutoff && (cornersHit >= 2 || colorRatio > 0.35);

    return {
      hasCross,
      score,
      crossBox: { x0: rx0 - 3, y0: ry0 - 3, x1: rx1 + 3, y1: ry1 + 3 },
    };
  }

  function cleanLineAndQty(rawText) {
    let text = String(rawText || '').replace(/\s+/g, ' ').trim();
    let ocrCross = false;

    if (END_CROSS_RE.test(text)) {
      ocrCross = true;
      text = text.replace(END_CROSS_RE, '').trim();
    } else if (END_CROSS_CI_RE.test(text)) {
      ocrCross = true;
      text = text.replace(END_CROSS_CI_RE, '').trim();
    }

    let qty = 1;
    text = text.replace(/^[-–—•·]\s*/, '').trim();

    const lm = text.match(LEAD_QTY_RE);
    if (lm && lm[2].trim().length >= 2) {
      const n = parseFloat(lm[1].replace(',', '.'));
      if (n > 0 && n <= 9999) {
        qty = n;
        text = lm[2].trim();
      }
    } else {
      const tm = text.match(TRAIL_QTY_RE);
      if (tm && tm[1].trim().length >= 3) {
        const n = parseFloat(tm[2].replace(',', '.'));
        if (n > 0 && n <= 999) {
          text = tm[1].replace(/[-–—:]\s*$/, '').trim();
          qty = n;
        }
      }
    }

    return { text, qty, ocrCross };
  }

  async function runDocumentOcr(canvas, options, onProgress) {
    if (!global.Tesseract) {
      throw new Error('No se cargó Tesseract.js. Verifica tu conexión a internet.');
    }

    const opts = Object.assign({ threshold: 155, marginPct: 78, sensitivity: 55 }, options || {});
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const { ink, colorPen } = buildInkMasks(imgData, canvas.width, canvas.height, opts.threshold);

    const result = await global.Tesseract.recognize(canvas, 'spa', {
      logger: (m) => {
        if (typeof onProgress === 'function' && m.status) {
          onProgress(m.status, Math.round((m.progress || 0) * 100));
        }
      },
    });

    const ocrLines = (result.data && result.data.lines) || [];

    // 1. Detectar línea de cliente (negrita en la parte superior izquierda)
    let clientCandidate = null;
    for (const line of ocrLines) {
      const txt = (line.text || '').trim();
      if (txt.length < 2) continue;
      const bb = line.bbox;
      if (bb.y0 > canvas.height * 0.28 || bb.x0 > canvas.width * 0.55) continue;

      const stroke = measureStrokeThickness(ink, canvas.width, bb);
      const lineH = bb.y1 - bb.y0;
      const leftBias = 1 - Math.min(1, bb.x0 / (canvas.width * 0.45));
      const topBias = 1 - Math.min(1, bb.y0 / (canvas.height * 0.28));
      const boldScore = stroke * 2.2 + (lineH / canvas.height) * 40 + leftBias * 2 + topBias * 1.5;

      if (!clientCandidate || boldScore > clientCandidate.boldScore) {
        clientCandidate = { line, txt: txt.replace(/^cliente\s*:\s*/i, '').trim(), boldScore, bbox: bb };
      }
    }

    // 2. Procesar líneas de artículos y detectar cruces (OCR + geometría de píxeles)
    const parsedLines = [];
    for (const line of ocrLines) {
      if (clientCandidate && line === clientCandidate.line) continue;
      const raw = (line.text || '').trim();
      if (raw.length < 2) continue;
      if (clientCandidate && line.bbox.y1 <= clientCandidate.bbox.y1 + 6) continue;
      if (/^(?:cant\.?|descripci[oó]n|art[ií]culo|falta|nota de pedido)/i.test(raw)) continue;

      const cleaned = cleanLineAndQty(raw);
      if (!cleaned.text || cleaned.text.length < 2) continue;

      const visualCross = scoreEndCrossMark(
        ink,
        colorPen,
        canvas.width,
        canvas.height,
        line.bbox,
        opts.marginPct,
        opts.sensitivity
      );

      parsedLines.push({
        text: cleaned.text,
        qty: cleaned.qty,
        hasCross: cleaned.ocrCross || visualCross.hasCross,
        source: cleaned.ocrCross && visualCross.hasCross ? 'ocr+visual' : cleaned.ocrCross ? 'ocr' : visualCross.hasCross ? 'visual' : 'none',
        crossScore: visualCross.score,
        bbox: line.bbox,
        crossBox: visualCross.crossBox,
      });
    }

    return {
      clientName: clientCandidate ? clientCandidate.txt : '',
      clientBox: clientCandidate ? clientCandidate.bbox : null,
      lines: parsedLines,
      rawText: (result.data && result.data.text) || '',
    };
  }

  global.FaltantesOCR = { runDocumentOcr, cleanLineAndQty };
})(window);
