/**
 * Motor OCR por zonas para remitos/pedidos con el formato de referencia:
 * - Sector AMARILLO (sup. izq.): Cliente
 * - Sector AZUL (sup. centro): Vendedor
 * - Sector VERDE (sup. der.): N.º de pedido
 * - Sector ROJO (der., columnas Real / Stock / Ubicación): Búsqueda de cruces (X / ✕ / +)
 * - Tabla izquierda (Código | Descripción multilínea | Cantidad)
 */
(function (global) {
  'use strict';

  // Coordenadas normalizadas (0..1) medidas sobre el documento de referencia (1345x1899)
  const DEFAULT_ZONES = {
    client: { x0: 0.005, y0: 0.025, x1: 0.340, y1: 0.056 },   // Amarillo
    seller: { x0: 0.335, y0: 0.024, x1: 0.665, y1: 0.055 },   // Azul
    orderNum: { x0: 0.665, y0: 0.000, x1: 0.992, y1: 0.042 }, // Verde
    date: { x0: 0.335, y0: 0.000, x1: 0.660, y1: 0.026 },     // Fecha superior central
    crossArea: { x0: 0.668, y0: 0.231, x1: 0.998, y1: 0.966 } // Rojo (Real / Stock / Ubicacion)
  };

  const CODE_RE = /^[A-Z0-9]{4,10}$/;
  const QTY_END_RE = /\s(\d{1,5}(?:[.,]\d{1,2})?)$/;
  const HEADER_RE = /\b(?:codigo|c[oó]digo)\b|\bdescripci[oó]n\b|\bcantidad\b/i;
  const STOP_RE = /\btotal\s+unidades\b|\bobservaciones\b|\btiempo\s+de\s+preparaci|\bbultos\s*:|\bpreparo\s*:/i;

  function applyOffset(zone, dx, dy) {
    const clamp = (v) => Math.max(0, Math.min(1, v));
    return {
      x0: clamp(zone.x0 + dx),
      y0: clamp(zone.y0 + dy),
      x1: clamp(zone.x1 + dx),
      y1: clamp(zone.y1 + dy),
    };
  }

  function normRectToPx(zone, w, h) {
    const x0 = Math.max(0, Math.min(w - 1, Math.round(zone.x0 * w)));
    const y0 = Math.max(0, Math.min(h - 1, Math.round(zone.y0 * h)));
    const x1 = Math.max(x0 + 1, Math.min(w, Math.round(zone.x1 * w)));
    const y1 = Math.max(y0 + 1, Math.min(h, Math.round(zone.y1 * h)));
    return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
  }

  function makeCropCanvas(srcCanvas, pxRect, upscale = 1, boostContrast = false) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(pxRect.w * upscale));
    c.height = Math.max(1, Math.round(pxRect.h * upscale));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(srcCanvas, pxRect.x0, pxRect.y0, pxRect.w, pxRect.h, 0, 0, c.width, c.height);

    if (boostContrast) {
      const id = ctx.getImageData(0, 0, c.width, c.height);
      const d = id.data;
      for (let i = 0; i < d.length; i += 4) {
        const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        const v = lum < 175 ? Math.max(0, lum * 0.72) : Math.min(255, lum + (255 - lum) * 0.55);
        d[i] = d[i + 1] = d[i + 2] = v;
      }
      ctx.putImageData(id, 0, 0);
    }
    return c;
  }

  function buildInkMasks(imgData, width, height, threshold) {
    const data = imgData.data;
    const total = width * height;
    const ink = new Uint8Array(total);
    const colorPen = new Uint8Array(total);

    for (let i = 0, p = 0; i < total; i++, p += 4) {
      const r = data[p], g = data[p + 1], b = data[p + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const isRed = r > 120 && r - g > 42 && r - b > 42;
      const isBlue = b > 110 && b - r > 35 && lum < 200;
      const isStrongPen = sat > 55 && lum < 195;
      if (lum < threshold || isRed || isBlue || isStrongPen) ink[i] = 1;
      if (isRed || isBlue || isStrongPen) colorPen[i] = 1;
    }
    return { ink, colorPen };
  }

  function parseQtyValue(raw) {
    if (!raw) return 1;
    const cleaned = String(raw).replace(/\s+/g, '').replace(',', '.');
    const n = parseFloat(cleaned);
    return Number.isFinite(n) && n > 0 && n < 100000 ? n : 1;
  }

  function normalizeDateToIso(rawText) {
    const m = String(rawText || '').match(/\b(\d{1,2})\s*[\/\-]\s*(\d{1,2})\s*[\/\-]\s*(\d{2,4})\b/);
    if (!m) return '';
    const dd = m[1].padStart(2, '0');
    const mm = m[2].padStart(2, '0');
    const yyyy = m[3].length === 2 ? '20' + m[3] : m[3];
    return `${yyyy}-${mm}-${dd}`;
  }

  /**
   * Agrupa líneas OCR de la tabla izquierda (Código | Descripción multilínea | Cantidad)
   * y calcula la banda vertical exacta [y0, y1] de cada artículo para cruzarla con el área roja.
   */
  function parseTableRowsFromOcrLines(ocrLines, tableOffsetX, tableOffsetY, tableWidth, imgW) {
    const codeMaxX = tableOffsetX + tableWidth * 0.24;
    const sorted = (ocrLines || [])
      .filter((l) => l && l.text && l.text.trim().length > 0 && l.bbox)
      .map((l) => ({
        raw: l.text.replace(/\s+/g, ' ').trim(),
        words: (l.words || []).filter((w) => w && w.text && w.text.trim()),
        bbox: {
          x0: tableOffsetX + l.bbox.x0,
          y0: tableOffsetY + l.bbox.y0,
          x1: tableOffsetX + l.bbox.x1,
          y1: tableOffsetY + l.bbox.y1,
        },
        relX0: l.bbox.x0,
        relY0: l.bbox.y0,
      }))
      .sort((a, b) => a.bbox.y0 - b.bbox.y0);

    let headerBottomY = null;
    let tableStarted = false;
    const items = [];
    let current = null;

    for (const line of sorted) {
      const txt = line.raw;

      // Detectar fin de tabla
      if (STOP_RE.test(txt)) {
        if (current) { items.push(current); current = null; }
        if (tableStarted) break;
        continue;
      }

      // Detectar encabezado de columnas (Codigo / Descripcion / Cantidad)
      if (!tableStarted && HEADER_RE.test(txt)) {
        headerBottomY = Math.max(headerBottomY || 0, line.bbox.y1);
        tableStarted = true;
        continue;
      }

      // Intentar extraer código, descripción y cantidad
      let code = '';
      let qty = null;
      let desc = txt;
      let isNewRow = false;

      if (line.words.length > 0) {
        const firstW = line.words[0];
        const firstAbsX = tableOffsetX + (firstW.bbox ? firstW.bbox.x0 : line.relX0);
        const firstClean = firstW.text.trim().replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');

        const lastW = line.words[line.words.length - 1];
        const lastClean = lastW.text.trim().replace(/[^\d.,]/g, '');
        const lastAbsX = tableOffsetX + (lastW.bbox ? lastW.bbox.x1 : 0);

        const looksLikeCode =
          firstAbsX <= codeMaxX &&
          CODE_RE.test(firstClean) &&
          /\d/.test(firstClean) &&
          !/^(?:PRE|CON|OBS|TEL|DOM|TIP|ZON|BUL|UND|CMS?|MTS?)$/i.test(firstClean);

        const looksLikeQty =
          /^\d{1,5}(?:[.,]\d{1,2})?$/.test(lastClean) &&
          (lastAbsX >= tableOffsetX + tableWidth * 0.72 || /\d[.,]\d{2}$/.test(lastClean));

        if (looksLikeCode) {
          code = firstClean.toUpperCase();
          isNewRow = true;
          const midWords = line.words.slice(1, looksLikeQty && line.words.length > 2 ? -1 : undefined);
          desc = midWords.map((w) => w.text.trim()).join(' ').trim();
          if (looksLikeQty) qty = parseQtyValue(lastClean);
        } else if (looksLikeQty && line.words.length >= 2) {
          // A veces OCR no leyó el código pero sí la cantidad decimal al final
          const prevQty = parseQtyValue(lastClean);
          if (/\d[.,]\d{2}$/.test(lastClean) && (!current || current.qty !== null)) {
            isNewRow = true;
            qty = prevQty;
            desc = line.words.slice(0, -1).map((w) => w.text.trim()).join(' ').trim();
          }
        }
      } else {
        // Fallback cuando solo llega texto plano sin words[]
        const parts = txt.split(' ');
        const maybeCode = (parts[0] || '').replace(/[^A-Za-z0-9]/g, '');
        const qtyMatch = txt.match(QTY_END_RE);
        if (CODE_RE.test(maybeCode) && /\d/.test(maybeCode)) {
          code = maybeCode.toUpperCase();
          isNewRow = true;
          desc = txt.slice(parts[0].length).trim();
          if (qtyMatch) {
            qty = parseQtyValue(qtyMatch[1]);
            desc = desc.replace(QTY_END_RE, '').trim();
          }
        }
      }

      if (isNewRow) {
        tableStarted = true;
        if (current) items.push(current);
        current = {
          code,
          text: desc.replace(/\s+/g, ' ').trim(),
          qty: qty !== null ? qty : 1,
          bbox: { ...line.bbox },
          firstLineY0: line.bbox.y0,
          lastLineY1: line.bbox.y1,
        };
      } else if (current && tableStarted) {
        // Línea de continuación de la descripción (ej: "SOBRES)", "BASE CORTA CON PERNO 9 MM...", "UND)", "X 600 MM")
        const isSmallGap = line.bbox.y0 - current.lastLineY1 < Math.max(40, imgW * 0.045);
        if (isSmallGap && txt.length >= 2) {
          current.text = `${current.text} ${txt}`.replace(/\s+/g, ' ').trim();
          current.bbox.y1 = Math.max(current.bbox.y1, line.bbox.y1);
          current.bbox.x1 = Math.max(current.bbox.x1, line.bbox.x1);
          current.lastLineY1 = line.bbox.y1;
        }
      }
    }

    if (current) items.push(current);

    return {
      headerBottomY,
      items: items.filter((it) => (it.text && it.text.length >= 2) || it.code),
    };
  }

  /**
   * Busca componentes conectados (marcas de cruz X / ✕ / + / birome roja o azul)
   * en TODA la franja horizontal del área ROJA correspondiente al renglón [y0, y1].
   */
  function findCrossInRedStrip(ink, colorPen, imgW, imgH, stripRect, sensitivity) {
    const x0 = Math.max(0, Math.min(imgW - 1, Math.round(stripRect.x0)));
    const x1 = Math.max(x0 + 1, Math.min(imgW, Math.round(stripRect.x1)));
    const y0 = Math.max(0, Math.min(imgH - 1, Math.round(stripRect.y0)));
    const y1 = Math.max(y0 + 1, Math.min(imgH, Math.round(stripRect.y1)));
    const sw = x1 - x0;
    const sh = y1 - y0;
    if (sw < 10 || sh < 8) return { hasCross: false, score: 0, crossBox: null };

    // Componentes conectados con pequeña dilatación implícita (radio 2 px) sobre el recorte rojo
    const visited = new Uint8Array(sw * sh);
    const clusters = [];

    for (let sy = 0; sy < sh; sy++) {
      for (let sx = 0; sx < sw; sx++) {
        const li = sy * sw + sx;
        if (visited[li]) continue;
        if (!ink[(y0 + sy) * imgW + (x0 + sx)]) continue;

        // BFS con vecindad 5x5 para unir trazos de birome ligeramente cortados
        const qx = [sx], qy = [sy];
        visited[li] = 1;
        let head = 0;
        let minX = sx, maxX = sx, minY = sy, maxY = sy, count = 0, colorCount = 0;

        while (head < qx.length && head < 4500) {
          const cx = qx[head], cy = qy[head];
          head++;
          count++;
          if (colorPen[(y0 + cy) * imgW + (x0 + cx)]) colorCount++;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          for (let ny = Math.max(0, cy - 2); ny <= Math.min(sh - 1, cy + 2); ny++) {
            for (let nx = Math.max(0, cx - 2); nx <= Math.min(sw - 1, cx + 2); nx++) {
              const ni = ny * sw + nx;
              if (!visited[ni] && ink[(y0 + ny) * imgW + (x0 + nx)]) {
                visited[ni] = 1;
                qx.push(nx);
                qy.push(ny);
              }
            }
          }
        }

        const cw = maxX - minX + 1;
        const ch = maxY - minY + 1;
        if (count >= 12 && cw >= 8 && ch >= 8 && cw <= sw * 0.65 && ch <= Math.max(sh, 110)) {
          clusters.push({
            x0: x0 + minX,
            y0: y0 + minY,
            x1: x0 + maxX,
            y1: y0 + maxY,
            cw,
            ch,
            count,
            colorRatio: colorCount / Math.max(1, count),
          });
        }
      }
    }

    if (!clusters.length) return { hasCross: false, score: 0, crossBox: null };

    // Evaluar cada clúster buscando forma de cruz (ambas diagonales + centro + esquinas)
    let best = { hasCross: false, score: 0, crossBox: null };
    const cutoff = 1 - (sensitivity / 100) * 0.68;

    for (const cl of clusters) {
      const aspect = cl.cw / Math.max(1, cl.ch);
      if (aspect < 0.35 || aspect > 2.6) continue;

      const G = 16;
      const grid = new Uint8Array(G * G);
      let d1Hit = 0, d1Tot = 0, d2Hit = 0, d2Tot = 0, cHit = 0, cTot = 0, fill = 0;

      for (let gy = 0; gy < G; gy++) {
        const py = Math.min(cl.y1, cl.y0 + Math.floor(((gy + 0.5) / G) * cl.ch));
        for (let gx = 0; gx < G; gx++) {
          const px = Math.min(cl.x1, cl.x0 + Math.floor(((gx + 0.5) / G) * cl.cw));
          let hit = 0;
          for (let oy = -1; oy <= 1 && !hit; oy++) {
            for (let ox = -1; ox <= 1 && !hit; ox++) {
              const sy = Math.max(cl.y0, Math.min(cl.y1, py + oy));
              const sx = Math.max(cl.x0, Math.min(cl.x1, px + ox));
              if (ink[sy * imgW + sx]) hit = 1;
            }
          }
          grid[gy * G + gx] = hit;
          fill += hit;
          if (Math.abs(gx - gy) <= 2) { d1Tot++; d1Hit += hit; }
          if (Math.abs(gx + gy - (G - 1)) <= 2) { d2Tot++; d2Hit += hit; }
          if (gx >= 5 && gx <= 10 && gy >= 5 && gy <= 10) { cTot++; cHit += hit; }
        }
      }

      const corners = [[0, 0, 5, 5], [10, 0, 15, 5], [0, 10, 5, 15], [10, 10, 15, 15]];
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
      const fillRatio = fill / (G * G);

      // Forma de + también válida (horizontal + vertical + centro)
      let midH = 0, midV = 0;
      for (let g = 2; g < G - 2; g++) {
        midH += grid[7 * G + g] | grid[8 * G + g];
        midV += grid[g * G + 7] | grid[g * G + 8];
      }
      const plusScore = Math.min(midH / 12, midV / 12) * 0.95;

      const xShape =
        (Math.min(d1, d2) * 0.65 + ((d1 + d2) / 2) * 0.35) * 1.15 +
        ctr * 0.40 +
        (cornersHit / 4) * 0.50;

      const raw =
        Math.max(xShape, plusScore + ctr * 0.45) +
        (cl.colorRatio > 0.25 ? 0.35 : 0) -
        (fillRatio > 0.78 ? 0.50 : 0);

      const score = Math.max(0, Math.min(1, raw / 1.45));
      const valid = score >= cutoff && (cornersHit >= 3 || (cornersHit >= 2 && cl.colorRatio > 0.25) || plusScore >= 0.72);

      if (score > best.score) {
        best = {
          hasCross: valid,
          score,
          crossBox: { x0: cl.x0 - 4, y0: cl.y0 - 4, x1: cl.x1 + 4, y1: cl.y1 + 4 },
        };
      }
    }

    return best;
  }

  function cleanMetaText(raw, isOrderNum = false) {
    let s = String(raw || '').replace(/\s+/g, ' ').replace(/^[\s:|—–-]+|[\s:|—–-]+$/g, '').trim();
    if (isOrderNum) {
      s = s.replace(/^(?:pedido|n[°ºo.]?|remito|comprobante)\s*[:#\-]?\s*/i, '').trim();
    }
    return s;
  }

  async function runZonedDocumentOcr(canvas, options, onProgress) {
    if (!global.Tesseract) {
      throw new Error('No se cargó Tesseract.js. Verifica tu conexión a internet.');
    }

    const opts = Object.assign({
      threshold: 155,
      sensitivity: 55,
      offsetX: 0,
      offsetY: 0,
      redStartX: DEFAULT_ZONES.crossArea.x0,
    }, options || {});

    const w = canvas.width;
    const h = canvas.height;

    const zones = {
      client: applyOffset(DEFAULT_ZONES.client, opts.offsetX, opts.offsetY),
      seller: applyOffset(DEFAULT_ZONES.seller, opts.offsetX, opts.offsetY),
      orderNum: applyOffset(DEFAULT_ZONES.orderNum, opts.offsetX, opts.offsetY),
      date: applyOffset(DEFAULT_ZONES.date, opts.offsetX, opts.offsetY),
      crossArea: {
        x0: Math.max(0.50, Math.min(0.90, opts.redStartX + opts.offsetX)),
        y0: Math.max(0.10, Math.min(0.50, DEFAULT_ZONES.crossArea.y0 + opts.offsetY)),
        x1: Math.min(0.998, DEFAULT_ZONES.crossArea.x1),
        y1: Math.min(0.985, DEFAULT_ZONES.crossArea.y1 + opts.offsetY),
      },
    };

    const pxClient = normRectToPx(zones.client, w, h);
    const pxSeller = normRectToPx(zones.seller, w, h);
    const pxOrder = normRectToPx(zones.orderNum, w, h);
    const pxDate = normRectToPx(zones.date, w, h);

    // Recortes ampliados para vista previa y máxima precisión OCR
    const cClient = makeCropCanvas(canvas, pxClient, 2.5, true);
    const cSeller = makeCropCanvas(canvas, pxSeller, 2.5, true);
    const cOrder = makeCropCanvas(canvas, pxOrder, 2.5, true);
    const cDate = makeCropCanvas(canvas, pxDate, 2.5, true);

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const { ink, colorPen } = buildInkMasks(ctx.getImageData(0, 0, w, h), w, h, opts.threshold);

    const emit = (msg, pct) => {
      if (typeof onProgress === 'function') onProgress(msg, pct);
    };

    emit('Iniciando motor OCR en español...', 8);
    const worker = await global.Tesseract.createWorker('spa', 1, {
      logger: (m) => {
        if (m.status === 'loading language traineddata') {
          emit(`Descargando idioma español (${Math.round((m.progress || 0) * 100)}%)...`, 12 + Math.round((m.progress || 0) * 20));
        }
      },
    });

    try {
      // 1. Sector AMARILLO — Cliente
      emit('Leyendo Cliente (sector amarillo)...', 38);
      const rClient = await worker.recognize(cClient);
      const clientName = cleanMetaText(rClient.data.text);

      // 2. Sector AZUL — Vendedor
      emit('Leyendo Vendedor (sector azul)...', 48);
      const rSeller = await worker.recognize(cSeller);
      const sellerName = cleanMetaText(rSeller.data.text);

      // 3. Sector VERDE — N.º de pedido
      emit('Leyendo N.º de pedido (sector verde)...', 58);
      const rOrder = await worker.recognize(cOrder);
      const orderNumber = cleanMetaText(rOrder.data.text, true);

      // 4. Fecha (superior central)
      const rDate = await worker.recognize(cDate);
      const docDate = normalizeDateToIso(rDate.data.text);

      // 5. Tabla izquierda (Codigo | Descripcion | Cantidad) sin el área roja
      emit('Transcribiendo tabla de artículos...', 72);
      const tableRect = normRectToPx({
        x0: 0.005,
        y0: Math.max(0.14, zones.crossArea.y0 - 0.045),
        x1: Math.min(0.70, zones.crossArea.x0 + 0.004),
        y1: zones.crossArea.y1,
      }, w, h);
      const cTable = makeCropCanvas(canvas, tableRect, 1.5, false);
      const rTable = await worker.recognize(cTable);

      // Reescala bbox de Tesseract desde cTable (1.5x) al canvas original (1x)
      const scaleInv = 1 / 1.5;
      const scaledLines = (rTable.data.lines || []).map((l) => ({
        text: l.text,
        bbox: {
          x0: l.bbox.x0 * scaleInv,
          y0: l.bbox.y0 * scaleInv,
          x1: l.bbox.x1 * scaleInv,
          y1: l.bbox.y1 * scaleInv,
        },
        words: (l.words || []).map((wd) => ({
          text: wd.text,
          bbox: wd.bbox ? {
            x0: wd.bbox.x0 * scaleInv,
            y0: wd.bbox.y0 * scaleInv,
            x1: wd.bbox.x1 * scaleInv,
            y1: wd.bbox.y1 * scaleInv,
          } : null,
        })),
      }));

      const parsed = parseTableRowsFromOcrLines(scaledLines, tableRect.x0, tableRect.y0, tableRect.w, w);

      // Ajustar borde superior del área roja si detectamos la línea de encabezado
      const redTopY = parsed.headerBottomY ? Math.max(0, parsed.headerBottomY + 2) : Math.round(zones.crossArea.y0 * h);
      const pxCrossArea = {
        x0: Math.round(zones.crossArea.x0 * w),
        y0: redTopY,
        x1: Math.round(zones.crossArea.x1 * w),
        y1: Math.round(zones.crossArea.y1 * h),
      };

      // 6. Buscar cruces dentro del ÁREA ROJA para cada renglón de artículo
      emit('Buscando cruces en el área roja...', 90);
      const lines = parsed.items.map((item, idx) => {
        const nextItem = parsed.items[idx + 1];
        const rowPadTop = 6;
        const rowBottom = nextItem
          ? Math.max(item.bbox.y1 + 6, Math.round((item.bbox.y1 + nextItem.bbox.y0) / 2))
          : Math.min(pxCrossArea.y1, item.bbox.y1 + Math.max(24, Math.round(h * 0.018)));

        const strip = {
          x0: pxCrossArea.x0,
          y0: Math.max(pxCrossArea.y0, item.bbox.y0 - rowPadTop),
          x1: pxCrossArea.x1,
          y1: Math.min(pxCrossArea.y1, rowBottom),
        };

        const cross = findCrossInRedStrip(ink, colorPen, w, h, strip, opts.sensitivity);
        return {
          code: item.code,
          text: item.text,
          qty: item.qty,
          hasCross: cross.hasCross,
          crossScore: cross.score,
          bbox: item.bbox,
          redStrip: strip,
          crossBox: cross.crossBox,
        };
      });

      emit('Listo', 100);
      return {
        clientName,
        sellerName,
        orderNumber,
        docDate,
        zonesPx: {
          client: pxClient,
          seller: pxSeller,
          orderNum: pxOrder,
          crossArea: pxCrossArea,
        },
        crops: {
          client: cClient.toDataURL('image/jpeg', 0.85),
          seller: cSeller.toDataURL('image/jpeg', 0.85),
          orderNum: cOrder.toDataURL('image/jpeg', 0.85),
        },
        lines,
      };
    } finally {
      await worker.terminate();
    }
  }

  global.FaltantesOCR = {
    DEFAULT_ZONES,
    runZonedDocumentOcr,
    parseTableRowsFromOcrLines,
    findCrossInRedStrip,
    normalizeDateToIso,
  };
})(window);
