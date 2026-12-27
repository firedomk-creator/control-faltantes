(function () {
  'use strict';

  const STORAGE_KEY = 'control_faltantes_zonas_v2';
  const today = () => new Date().toISOString().slice(0, 10);
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

  let docs = [];
  let draft = { clientName: '', sellerName: '', orderNumber: '', docDate: today(), lines: [] };
  let lastOverlay = null;
  let lastSourceCanvas = null;

  const $ = (id) => document.getElementById(id);

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      if (Array.isArray(saved)) docs = saved;
    } catch { docs = []; }
  }

  function persist() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(docs)); } catch {}
  }

  function esc(str) {
    return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function normCode(c) {
    return String(c || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  function normDesc(s) {
    return String(s || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/["""''′″]/g, '"')
      .replace(/[.,;:]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .split(' ')
      .map((w) => (w.length > 5 && w.endsWith('es') && !/(?:mes|res|tes)$/.test(w) ? w.slice(0, -2) : w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w))
      .join(' ');
  }

  function getItemKey(line) {
    const code = normCode(line.code);
    if (code.length >= 4) return 'CODE:' + code;
    return 'DESC:' + normDesc(line.text);
  }

  function consolidate() {
    const map = new Map();
    const allClients = new Set();

    for (const doc of docs) {
      const client = (doc.clientName || 'Sin cliente').trim();
      const seller = (doc.sellerName || '').trim();
      const orderNum = (doc.orderNumber || '').trim();

      for (const line of doc.lines || []) {
        if (!line.hasCross) continue;
        const name = (line.text || '').trim();
        const code = normCode(line.code);
        if (!name && !code) continue;

        const qty = Math.max(0.01, parseFloat(line.qty) || 1);
        const key = getItemKey(line);
        allClients.add(client);

        if (!map.has(key)) {
          map.set(key, {
            key,
            code,
            displayName: name || code,
            totalQty: 0,
            clients: new Map(), // client -> { qty, orders: Set, sellers: Set }
            orders: new Set(),
            sellers: new Set(),
            docIds: new Set(),
          });
        }

        const entry = map.get(key);
        if (!entry.code && code) entry.code = code;
        if (name.length > entry.displayName.length) entry.displayName = name;
        entry.totalQty = Math.round((entry.totalQty + qty) * 100) / 100;
        entry.docIds.add(doc.id);
        if (orderNum) entry.orders.add(orderNum);
        if (seller) entry.sellers.add(seller);

        if (!entry.clients.has(client)) {
          entry.clients.set(client, { qty: 0, orders: new Set(), sellers: new Set() });
        }
        const cEntry = entry.clients.get(client);
        cEntry.qty = Math.round((cEntry.qty + qty) * 100) / 100;
        if (orderNum) cEntry.orders.add(orderNum);
        if (seller) cEntry.sellers.add(seller);
      }
    }

    const rows = Array.from(map.values()).map((it) => {
      const clientNames = Array.from(it.clients.keys());
      const orderNames = Array.from(it.orders);
      const sellerNames = Array.from(it.sellers);

      const clientBreakdown = clientNames.map((n) => {
        const info = it.clients.get(n);
        const extras = [];
        if (info.orders.size) extras.push(`Ped: ${Array.from(info.orders).join('/')}`);
        if (info.sellers.size) extras.push(`Vend: ${Array.from(info.sellers).join('/')}`);
        return `${n} (${info.qty})${extras.length ? ' [' + extras.join(' · ') + ']' : ''}`;
      }).join(', ');

      return {
        key: it.key,
        code: it.code,
        displayName: it.displayName,
        totalQty: it.totalQty,
        clientNames,
        clientsCsv: clientNames.join(', '),
        orderNames,
        ordersCsv: orderNames.join(', '),
        sellerNames,
        sellersCsv: sellerNames.join(', '),
        clientBreakdown,
        clientCount: clientNames.length,
        orderCount: it.docIds.size,
      };
    }).sort((a, b) => b.totalQty - a.totalQty || a.displayName.localeCompare(b.displayName, 'es'));

    const totalQty = Math.round(rows.reduce((s, r) => s + r.totalQty, 0) * 100) / 100;
    return { rows, uniqueClients: allClients.size, totalQty };
  }

  function getCalibOptions() {
    return {
      offsetX: Number($('rngOffsetX').value) / 100,
      offsetY: Number($('rngOffsetY').value) / 100,
      redStartX: Number($('rngRedStart').value) / 100,
      sensitivity: Number($('rngSens').value),
      threshold: 155,
    };
  }

  function drawZoneRect(ctx, r, color, fill, label) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = fill;
    ctx.lineWidth = 3;
    ctx.fillRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
    ctx.strokeRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
    if (label) {
      ctx.font = 'bold 14px system-ui, sans-serif';
      const tw = ctx.measureText(label).width + 10;
      const ly = Math.max(0, r.y0);
      ctx.fillStyle = color;
      ctx.fillRect(r.x0, ly, tw, 20);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, r.x0 + 5, ly + 15);
    }
    ctx.restore();
  }

  function drawOverlay() {
    if (!lastSourceCanvas) return;
    const target = $('previewCanvas');
    target.width = lastSourceCanvas.width;
    target.height = lastSourceCanvas.height;
    const ctx = target.getContext('2d');
    ctx.drawImage(lastSourceCanvas, 0, 0);

    const w = target.width;
    const h = target.height;
    const z = window.FaltantesOCR.DEFAULT_ZONES;
    const opt = getCalibOptions();

    const toPx = (norm, dx = 0, dy = 0) => ({
      x0: Math.max(0, Math.round((norm.x0 + dx) * w)),
      y0: Math.max(0, Math.round((norm.y0 + dy) * h)),
      x1: Math.min(w, Math.round((norm.x1 + dx) * w)),
      y1: Math.min(h, Math.round((norm.y1 + dy) * h)),
    });

    const zPx = (lastOverlay && lastOverlay.zonesPx) ? lastOverlay.zonesPx : {
      client: toPx(z.client, opt.offsetX, opt.offsetY),
      seller: toPx(z.seller, opt.offsetX, opt.offsetY),
      orderNum: toPx(z.orderNum, opt.offsetX, opt.offsetY),
      crossArea: {
        x0: Math.round(Math.max(0.5, Math.min(0.9, opt.redStartX + opt.offsetX)) * w),
        y0: Math.round(Math.max(0.1, z.crossArea.y0 + opt.offsetY) * h),
        x1: Math.round(z.crossArea.x1 * w),
        y1: Math.round(Math.min(0.985, z.crossArea.y1 + opt.offsetY) * h),
      },
    };

    drawZoneRect(ctx, zPx.client, '#ca8a04', 'rgba(234,179,8,0.16)', 'CLIENTE');
    drawZoneRect(ctx, zPx.seller, '#2563eb', 'rgba(37,99,235,0.14)', 'VENDEDOR');
    drawZoneRect(ctx, zPx.orderNum, '#16a34a', 'rgba(22,163,74,0.15)', 'N.º PEDIDO');
    drawZoneRect(ctx, zPx.crossArea, '#dc2626', 'rgba(220,38,38,0.08)', 'ÁREA CRUCES');

    draft.lines.forEach((line, idx) => {
      if (line.bbox) {
        ctx.save();
        ctx.strokeStyle = line.hasCross ? '#dc2626' : 'rgba(100,116,139,0.5)';
        ctx.fillStyle = line.hasCross ? 'rgba(220,38,38,0.10)' : 'rgba(100,116,139,0.04)';
        ctx.lineWidth = line.hasCross ? 2.5 : 1.2;
        ctx.fillRect(line.bbox.x0, line.bbox.y0, line.bbox.x1 - line.bbox.x0, line.bbox.y1 - line.bbox.y0);
        ctx.strokeRect(line.bbox.x0, line.bbox.y0, line.bbox.x1 - line.bbox.x0, line.bbox.y1 - line.bbox.y0);
        ctx.font = 'bold 13px system-ui, sans-serif';
        ctx.fillStyle = line.hasCross ? '#dc2626' : '#475569';
        ctx.fillRect(line.bbox.x0, line.bbox.y0, line.hasCross ? 36 : 22, 18);
        ctx.fillStyle = '#fff';
        ctx.fillText(line.hasCross ? `${idx + 1}✕` : `${idx + 1}`, line.bbox.x0 + 4, line.bbox.y0 + 13);
        ctx.restore();
      }
      if (line.redStrip && line.hasCross) {
        ctx.save();
        ctx.fillStyle = 'rgba(220,38,38,0.16)';
        ctx.fillRect(line.redStrip.x0, line.redStrip.y0, line.redStrip.x1 - line.redStrip.x0, line.redStrip.y1 - line.redStrip.y0);
        ctx.restore();
      }
      if (line.crossBox && line.hasCross) {
        ctx.save();
        ctx.strokeStyle = '#991b1b';
        ctx.lineWidth = 3;
        ctx.strokeRect(line.crossBox.x0, line.crossBox.y0, line.crossBox.x1 - line.crossBox.x0, line.crossBox.y1 - line.crossBox.y0);
        ctx.restore();
      }
    });
  }

  function renderDraftLines() {
    const box = $('draftLines');
    if (!draft.lines.length) {
      box.innerHTML = '<p class="muted">Sin artículos todavía. Saca una foto o agrega una línea manual.</p>';
      return;
    }
    box.innerHTML = draft.lines.map((l) => `
      <div class="line-row ${l.hasCross ? 'has-cross' : ''}">
        <button type="button" class="cross-btn ${l.hasCross ? 'active' : ''}" data-cross="${l.id}" title="Marcar/desmarcar cruz">${l.hasCross ? '✕' : '—'}</button>
        <input type="text" data-code="${l.id}" value="${esc(l.code || '')}" placeholder="Código" />
        <input type="text" class="desc-inp" data-text="${l.id}" value="${esc(l.text)}" placeholder="Descripción del artículo" />
        <input type="number" class="qty-inp" min="0.01" step="any" data-qty="${l.id}" value="${esc(l.qty)}" />
        <button type="button" data-del="${l.id}" title="Quitar">×</button>
      </div>
    `).join('');

    box.querySelectorAll('[data-cross]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = draft.lines.find((x) => x.id === btn.dataset.cross);
        if (item) { item.hasCross = !item.hasCross; renderDraftLines(); drawOverlay(); }
      });
    });
    box.querySelectorAll('[data-code]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const item = draft.lines.find((x) => x.id === inp.dataset.code);
        if (item) item.code = inp.value;
      });
    });
    box.querySelectorAll('[data-text]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const item = draft.lines.find((x) => x.id === inp.dataset.text);
        if (item) item.text = inp.value;
      });
    });
    box.querySelectorAll('[data-qty]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const item = draft.lines.find((x) => x.id === inp.dataset.qty);
        if (item) item.qty = Math.max(0.01, parseFloat(inp.value) || 1);
      });
    });
    box.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        draft.lines = draft.lines.filter((x) => x.id !== btn.dataset.del);
        renderDraftLines();
        drawOverlay();
      });
    });
  }

  function renderConsolidated() {
    const { rows, uniqueClients, totalQty } = consolidate();
    $('kpiUnique').textContent = rows.length;
    $('kpiTotalQty').textContent = totalQty;
    $('kpiClients').textContent = uniqueClients;
    $('kpiDocs').textContent = docs.length;

    const q = ($('searchInput').value || '').toLowerCase().trim();
    const list = q
      ? rows.filter((r) =>
          (r.code || '').toLowerCase().includes(q) ||
          r.displayName.toLowerCase().includes(q) ||
          r.clientBreakdown.toLowerCase().includes(q) ||
          r.ordersCsv.toLowerCase().includes(q) ||
          r.sellersCsv.toLowerCase().includes(q)
        )
      : rows;

    const tbody = $('tableBody');
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="muted">Aún no hay artículos con cruz registrados.</td></tr>';
      return;
    }

    tbody.innerHTML = list.map((r, i) => `
      <tr>
        <td class="num">${i + 1}</td>
        <td><code>${esc(r.code || '—')}</code></td>
        <td><strong>${esc(r.displayName)}</strong></td>
        <td class="num"><strong>${r.totalQty}</strong></td>
        <td>${r.clientNames.map((n) => `<span class="chip yellow">${esc(n)}</span>`).join('')}</td>
        <td>
          ${r.orderNames.map((o) => `<span class="chip green">#${esc(o)}</span>`).join('')}
          ${r.sellerNames.map((v) => `<span class="chip blue">${esc(v)}</span>`).join('')}
        </td>
        <td class="muted">${esc(r.clientBreakdown)}</td>
      </tr>
    `).join('');
  }

  function renderHistory() {
    const wrap = $('historyList');
    if (!docs.length) {
      wrap.innerHTML = '<p class="muted">Sin pedidos cargados aún.</p>';
      return;
    }
    wrap.innerHTML = docs.slice().reverse().map((doc) => {
      const crossed = (doc.lines || []).filter((l) => l.hasCross);
      return `
        <div class="hist-card">
          <div class="row-between">
            <div>
              <strong>${esc(doc.clientName || 'Sin cliente')}</strong>
              <div class="muted">Pedido: <strong>${esc(doc.orderNumber || '—')}</strong> · Vendedor: <strong>${esc(doc.sellerName || '—')}</strong> · ${esc(doc.date || '')}</div>
            </div>
            <button type="button" class="danger" data-del-doc="${doc.id}">Eliminar</button>
          </div>
          <div class="muted">${crossed.map((l) => `✕ ${l.code ? '[' + esc(l.code) + '] ' : ''}${esc(l.text)} (${l.qty})`).join('<br/>')}</div>
        </div>
      `;
    }).join('');

    wrap.querySelectorAll('[data-del-doc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        docs = docs.filter((d) => d.id !== btn.dataset.delDoc);
        persist();
        renderConsolidated();
        renderHistory();
      });
    });
  }

  function showCrop(imgId, dataUrl) {
    const el = $(imgId);
    if (dataUrl) { el.src = dataUrl; el.classList.remove('hidden'); }
    else { el.classList.add('hidden'); }
  }

  async function runOcrOnCanvas(c) {
    $('progressWrap').classList.remove('hidden');
    $('progressText').textContent = 'Analizando zonas del pedido...';
    $('progressFill').style.width = '6%';

    try {
      const res = await window.FaltantesOCR.runZonedDocumentOcr(
        c,
        getCalibOptions(),
        (msg, pct) => {
          $('progressText').textContent = msg;
          $('progressFill').style.width = `${Math.max(5, pct)}%`;
        }
      );

      lastOverlay = { zonesPx: res.zonesPx };
      draft.clientName = res.clientName;
      draft.sellerName = res.sellerName;
      draft.orderNumber = res.orderNumber;
      draft.docDate = res.docDate || today();
      draft.lines = res.lines.map((l) => ({ ...l, id: uid() }));

      $('clientInput').value = draft.clientName;
      $('sellerInput').value = draft.sellerName;
      $('orderInput').value = draft.orderNumber;
      $('dateInput').value = draft.docDate;

      showCrop('cropClient', res.crops.client);
      showCrop('cropSeller', res.crops.seller);
      showCrop('cropOrder', res.crops.orderNum);

      $('btnReocr').disabled = false;
      renderDraftLines();
      drawOverlay();

      const cCnt = res.lines.filter((l) => l.hasCross).length;
      $('progressText').textContent = `Listo: ${res.lines.length} artículos leídos · ${cCnt} marcados con cruz en el área roja.`;
    } catch (err) {
      $('progressText').textContent = 'Error OCR: ' + err.message;
    }
  }

  function loadImageFile(file) {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const maxW = 1400;
      const scale = Math.min(1, maxW / img.naturalWidth);
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * scale);
      c.height = Math.round(img.naturalHeight * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      lastSourceCanvas = c;
      lastOverlay = null;
      $('previewHint').classList.add('hidden');
      $('previewCanvas').classList.remove('hidden');
      drawOverlay();
      runOcrOnCanvas(c);
    };
    img.src = url;
  }

  // Genera un pedido de prueba con el formato exacto de referencia y 2 cruces en el área roja
  function loadDemoOrder() {
    const w = 1000, h = 1412;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    // Zonas de texto exactas del remito de referencia
    ctx.fillStyle = '#111827';
    ctx.font = 'bold 20px Arial';
    ctx.fillText('31/08/2026', 410, 28);
    ctx.font = 'bold 22px Arial';
    ctx.fillText('FERRETERIA SUR', 14, 64);      // Sector amarillo (Cliente)
    ctx.fillText('JUAN PEREZ', 355, 62);         // Sector azul (Vendedor)
    ctx.fillText('PED-004821', 690, 34);         // Sector verde (Nro pedido)

    ctx.font = '18px Arial';
    ctx.fillText('20235242479', 14, 96);
    ctx.fillText('Responsable Monotributo', 355, 96);
    ctx.fillText('Domicilio Entrega: AV SAN MARTIN 4085', 14, 128);
    ctx.strokeStyle = '#111827'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(14, 186); ctx.lineTo(980, 186); ctx.stroke();

    // Encabezado tabla
    ctx.font = 'bold 17px Arial';
    ctx.fillText('Codigo', 18, 318);
    ctx.fillText('Descripcion', 170, 318);
    ctx.fillText('Cantidad', 585, 318);
    ctx.fillText('Real', 725, 318);
    ctx.fillText('Stock', 815, 318);
    ctx.fillText('Ubicacion', 895, 318);

    const rows = [
      { code: 'BRU061', lines: ['CEBO RATICIDA DISPLAY (50 GR C/U) (24', 'SOBRES)'], qty: '2.00', cross: true },
      { code: 'HER803', lines: ['RUEDA MACIZA PARA CARRETILLA'], qty: '2.00', cross: false },
      { code: 'COR150', lines: ['BISAGRA PARA ATORNILLAR LARGO 10 CM', 'BASE CORTA CON PERNO 9 MM'], qty: '10.00', cross: true },
      { code: 'JAR012', lines: ['BORDEADORA 550 W 2 RULEMAN'], qty: '2.00', cross: false },
    ];

    let y = 356;
    ctx.font = '18px Arial';
    for (const r of rows) {
      ctx.fillStyle = '#111827';
      ctx.fillText(r.code, 18, y);
      ctx.fillText(r.qty, 610, y);
      r.lines.forEach((tl, i) => ctx.fillText(tl, 170, y + i * 24));
      if (r.cross) {
        // Cruz roja dibujada en el área roja (Real/Stock/Ubicación)
        const cx = 760, cy = y + (r.lines.length > 1 ? 6 : -4);
        ctx.save();
        ctx.strokeStyle = '#dc2626';
        ctx.lineWidth = 6;
        ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(cx - 18, cy - 18); ctx.lineTo(cx + 18, cy + 18); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx + 18, cy - 18); ctx.lineTo(cx - 18, cy + 18); ctx.stroke();
        ctx.restore();
      }
      y += r.lines.length * 24 + 34;
    }

    ctx.font = 'bold 18px Arial';
    ctx.fillText('Total unidades:', 170, y + 30);
    ctx.fillText('16.00', 610, y + 30);

    lastSourceCanvas = c;
    lastOverlay = null;
    $('previewHint').classList.add('hidden');
    $('previewCanvas').classList.remove('hidden');
    drawOverlay();
    runOcrOnCanvas(c);
  }

  function saveOrder() {
    const clientName = $('clientInput').value.trim();
    const sellerName = $('sellerInput').value.trim();
    const orderNumber = $('orderInput').value.trim();
    const docDate = $('dateInput').value || today();

    if (!clientName) {
      alert('Completa el Cliente (sector amarillo).');
      $('clientInput').focus();
      return;
    }
    const lines = draft.lines
      .map((l) => ({
        code: (l.code || '').trim().toUpperCase(),
        text: (l.text || '').trim(),
        qty: Math.max(0.01, parseFloat(l.qty) || 1),
        hasCross: !!l.hasCross,
      }))
      .filter((l) => l.text || l.code);

    if (!lines.some((l) => l.hasCross)) {
      alert('Marca al menos un artículo con cruz (✕) en el área roja.');
      return;
    }

    docs.push({ id: uid(), clientName, sellerName, orderNumber, date: docDate, lines });
    persist();
    renderConsolidated();
    renderHistory();

    draft = { clientName: '', sellerName: '', orderNumber: '', docDate: today(), lines: [] };
    $('clientInput').value = '';
    $('sellerInput').value = '';
    $('orderInput').value = '';
    showCrop('cropClient', null);
    showCrop('cropSeller', null);
    showCrop('cropOrder', null);
    lastOverlay = null;
    renderDraftLines();
    drawOverlay();
  }

  function init() {
    load();
    $('dateInput').value = today();
    renderDraftLines();
    renderConsolidated();
    renderHistory();

    $('photoInput').addEventListener('change', (e) => { loadImageFile(e.target.files?.[0]); e.target.value = ''; });
    $('galleryInput').addEventListener('change', (e) => { loadImageFile(e.target.files?.[0]); e.target.value = ''; });
    $('btnDemo').addEventListener('click', loadDemoOrder);
    $('btnToggleCalib').addEventListener('click', () => $('calibPanel').classList.toggle('hidden'));
    $('btnReocr').addEventListener('click', () => { if (lastSourceCanvas) runOcrOnCanvas(lastSourceCanvas); });

    const syncLabels = () => {
      $('lblOffsetX').textContent = `${$('rngOffsetX').value}%`;
      $('lblOffsetY').textContent = `${$('rngOffsetY').value}%`;
      $('lblRedStart').textContent = `${$('rngRedStart').value}%`;
      $('lblSens').textContent = `${$('rngSens').value}%`;
      if (lastSourceCanvas && !lastOverlay) drawOverlay();
    };
    ['rngOffsetX', 'rngOffsetY', 'rngRedStart', 'rngSens'].forEach((id) => {
      $(id).addEventListener('input', syncLabels);
    });

    // Tocar un renglón en la foto marca/desmarca su cruz
    $('previewCanvas').addEventListener('click', (e) => {
      if (!draft.lines.length) return;
      const cv = e.currentTarget;
      const rect = cv.getBoundingClientRect();
      const y = (e.clientY - rect.top) * (cv.height / rect.height);
      for (const l of draft.lines) {
        const y0 = l.redStrip ? l.redStrip.y0 : l.bbox ? l.bbox.y0 : null;
        const y1 = l.redStrip ? l.redStrip.y1 : l.bbox ? l.bbox.y1 : null;
        if (y0 !== null && y >= y0 && y <= y1) {
          l.hasCross = !l.hasCross;
          renderDraftLines();
          drawOverlay();
          return;
        }
      }
    });

    $('btnAddLine').addEventListener('click', () => {
      draft.lines.push({ id: uid(), code: '', text: '', qty: 1, hasCross: true, bbox: null, redStrip: null, crossBox: null });
      renderDraftLines();
    });
    $('btnSaveOrder').addEventListener('click', saveOrder);
    $('btnExport').addEventListener('click', () => {
      const { rows } = consolidate();
      if (!rows.length) { alert('No hay artículos con cruz para exportar.'); return; }
      window.FaltantesExcel.exportToExcel(rows, docs);
    });
    $('btnClearAll').addEventListener('click', () => {
      if (!docs.length || !confirm('¿Borrar todos los pedidos guardados?')) return;
      docs = [];
      persist();
      renderConsolidated();
      renderHistory();
    });
    $('searchInput').addEventListener('input', renderConsolidated);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
