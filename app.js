(function () {
  'use strict';

  const STORAGE_KEY = 'control_faltantes_ocr_local_v1';
  const today = () => new Date().toISOString().slice(0, 10);
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

  let docs = [];
  let draft = { clientName: '', docDate: today(), docLabel: '', lines: [] };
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

  function normKey(s) {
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

  function consolidate() {
    const map = new Map();
    const allClients = new Set();

    for (const doc of docs) {
      const client = (doc.clientName || 'Sin cliente').trim();
      for (const line of doc.lines || []) {
        if (!line.hasCross) continue;
        const name = (line.text || '').trim();
        if (!name) continue;
        const qty = Math.max(1, parseFloat(line.qty) || 1);
        const key = normKey(name);
        allClients.add(client);

        if (!map.has(key)) {
          map.set(key, { key, displayName: name, totalQty: 0, clients: new Map(), docIds: new Set() });
        }
        const entry = map.get(key);
        entry.totalQty += qty;
        entry.docIds.add(doc.id);
        entry.clients.set(client, (entry.clients.get(client) || 0) + qty);
      }
    }

    const rows = Array.from(map.values()).map((it) => {
      const clientNames = Array.from(it.clients.keys());
      const clientBreakdown = clientNames.map((n) => `${n} (${it.clients.get(n)})`).join(', ');
      return {
        key: it.key,
        displayName: it.displayName,
        totalQty: it.totalQty,
        clientNames,
        clientsCsv: clientNames.join(', '),
        clientBreakdown,
        clientCount: clientNames.length,
        orderCount: it.docIds.size,
      };
    }).sort((a, b) => b.totalQty - a.totalQty || a.displayName.localeCompare(b.displayName, 'es'));

    return { rows, uniqueClients: allClients.size, totalQty: rows.reduce((s, r) => s + r.totalQty, 0) };
  }

  function drawOverlay() {
    if (!lastSourceCanvas) return;
    const target = $('previewCanvas');
    target.width = lastSourceCanvas.width;
    target.height = lastSourceCanvas.height;
    const ctx = target.getContext('2d');
    ctx.drawImage(lastSourceCanvas, 0, 0);

    if (!lastOverlay) return;
    if (lastOverlay.clientBox) {
      const b = lastOverlay.clientBox;
      ctx.strokeStyle = '#2563eb';
      ctx.fillStyle = 'rgba(37,99,235,0.12)';
      ctx.lineWidth = 3;
      ctx.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
      ctx.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
    }

    draft.lines.forEach((line) => {
      if (!line.bbox) return;
      const b = line.bbox;
      ctx.strokeStyle = line.hasCross ? '#dc2626' : '#64748b';
      ctx.fillStyle = line.hasCross ? 'rgba(220,38,38,0.10)' : 'rgba(100,116,139,0.05)';
      ctx.lineWidth = line.hasCross ? 2.5 : 1.2;
      ctx.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
      ctx.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
      if (line.hasCross && line.crossBox) {
        const xb = line.crossBox;
        ctx.strokeStyle = '#991b1b';
        ctx.lineWidth = 2;
        ctx.strokeRect(xb.x0, xb.y0, xb.x1 - xb.x0, xb.y1 - xb.y0);
      }
    });
  }

  function esc(str) {
    return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function renderDraftLines() {
    const box = $('draftLines');
    if (!draft.lines.length) {
      box.innerHTML = '<p class="muted">Sin líneas todavía. Toma una foto o agrega una línea manual.</p>';
      return;
    }
    box.innerHTML = draft.lines.map((l) => `
      <div class="line-row ${l.hasCross ? 'has-cross' : ''}">
        <button type="button" class="cross-btn ${l.hasCross ? 'active' : ''}" data-cross="${l.id}" title="Marcar/desmarcar cruz">${l.hasCross ? '✕' : '—'}</button>
        <input type="text" data-text="${l.id}" value="${esc(l.text)}" placeholder="Artículo" />
        <input type="number" min="1" step="1" data-qty="${l.id}" value="${esc(l.qty)}" />
        <button type="button" data-del="${l.id}" title="Quitar">×</button>
      </div>
    `).join('');

    box.querySelectorAll('[data-cross]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = draft.lines.find((x) => x.id === btn.dataset.cross);
        if (item) { item.hasCross = !item.hasCross; renderDraftLines(); drawOverlay(); }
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
        if (item) item.qty = Math.max(1, parseFloat(inp.value) || 1);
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
      ? rows.filter((r) => r.displayName.toLowerCase().includes(q) || r.clientBreakdown.toLowerCase().includes(q))
      : rows;

    const tbody = $('tableBody');
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted">Aún no hay artículos con cruz registrados.</td></tr>';
      return;
    }

    tbody.innerHTML = list.map((r, i) => `
      <tr>
        <td class="num">${i + 1}</td>
        <td><strong>${esc(r.displayName)}</strong></td>
        <td class="num"><strong>${r.totalQty}</strong></td>
        <td>${r.clientNames.map((n) => `<span class="chip">${esc(n)}</span>`).join('')}</td>
        <td class="muted">${esc(r.clientBreakdown)}</td>
        <td>Con cruz / No encontrado</td>
      </tr>
    `).join('');
  }

  async function processImageFile(file) {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = async () => {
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

      $('progressWrap').classList.remove('hidden');
      $('progressText').textContent = 'Iniciando OCR en español...';
      $('progressFill').style.width = '5%';

      try {
        const res = await window.FaltantesOCR.runDocumentOcr(
          c,
          { threshold: 155, marginPct: 78, sensitivity: 55 },
          (status, pct) => {
            $('progressText').textContent = `OCR: ${status} (${pct}%)`;
            $('progressFill').style.width = `${Math.max(5, pct)}%`;
          }
        );

        lastOverlay = { clientBox: res.clientBox };
        draft.clientName = res.clientName;
        draft.docLabel = file.name.replace(/\.[^.]+$/, '');
        draft.lines = res.lines.map((l) => ({ ...l, id: uid() }));

        $('clientInput').value = draft.clientName;
        $('labelInput').value = draft.docLabel;
        renderDraftLines();
        drawOverlay();
        $('progressText').textContent = `Listo: ${res.lines.length} líneas leídas (${res.lines.filter((l) => l.hasCross).length} con cruz).`;
      } catch (err) {
        $('progressText').textContent = 'Error OCR: ' + err.message;
      }
    };
    img.src = url;
  }

  function saveOrder() {
    const clientName = $('clientInput').value.trim();
    if (!clientName) {
      alert('Ingresa el nombre del cliente.');
      $('clientInput').focus();
      return;
    }
    const lines = draft.lines
      .map((l) => ({ text: l.text.trim(), qty: Math.max(1, parseFloat(l.qty) || 1), hasCross: !!l.hasCross }))
      .filter((l) => l.text);

    if (!lines.some((l) => l.hasCross)) {
      alert('Marca al menos un artículo con cruz (✕).');
      return;
    }

    docs.push({
      id: uid(),
      clientName,
      date: $('dateInput').value || today(),
      docLabel: $('labelInput').value.trim() || `Pedido ${docs.length + 1}`,
      lines,
    });
    persist();
    renderConsolidated();

    draft = { clientName: '', docDate: today(), docLabel: '', lines: [] };
    $('clientInput').value = '';
    $('labelInput').value = '';
    renderDraftLines();
    lastOverlay = null;
    drawOverlay();
  }

  function init() {
    load();
    $('dateInput').value = today();
    renderDraftLines();
    renderConsolidated();

    $('photoInput').addEventListener('change', (e) => {
      processImageFile(e.target.files?.[0]);
      e.target.value = '';
    });
    $('galleryInput').addEventListener('change', (e) => {
      processImageFile(e.target.files?.[0]);
      e.target.value = '';
    });
    $('btnAddLine').addEventListener('click', () => {
      draft.lines.push({ id: uid(), text: '', qty: 1, hasCross: true, bbox: null, crossBox: null });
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
    });
    $('searchInput').addEventListener('input', renderConsolidated);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
