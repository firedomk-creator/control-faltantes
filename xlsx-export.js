/**
 * Exportador Excel (.xlsx) para "Artículos con cruz o no encontrado".
 * Utiliza SheetJS (window.XLSX) si está disponible y ofrece respaldo CSV UTF-8 con BOM.
 */
(function (global) {
  'use strict';

  function exportToExcel(consolidatedRows, documents) {
    const today = new Date().toISOString().slice(0, 10);
    const totalUnits = consolidatedRows.reduce((s, r) => s + r.totalQty, 0);
    const uniqueClients = new Set(consolidatedRows.flatMap((r) => r.clientNames)).size;

    if (global.XLSX) {
      const wb = global.XLSX.utils.book_new();

      const summaryData = [
        ['ARTÍCULOS CON CRUZ O NO ENCONTRADO'],
        [`Fecha: ${new Date().toLocaleString('es-AR')}  |  Artículos únicos: ${consolidatedRows.length}  |  Cantidad total: ${totalUnits}  |  Clientes: ${uniqueClients}`],
        [],
        ['N.º', 'Artículo', 'Cantidad Total', 'Clientes con cruz', 'Cant. Clientes', 'Desglose por Cliente', 'Estado'],
        ...consolidatedRows.map((r, i) => [
          i + 1,
          r.displayName,
          r.totalQty,
          r.clientsCsv,
          r.clientCount,
          r.clientBreakdown,
          'Con cruz / No encontrado',
        ]),
        [
          '',
          `TOTAL GENERAL (${consolidatedRows.length} artículos)`,
          { f: consolidatedRows.length ? `SUM(C5:C${consolidatedRows.length + 4})` : '0', t: 'n', v: totalUnits },
          `Clientes únicos: ${uniqueClients}`,
          '',
          '',
          '',
        ],
      ];

      const ws1 = global.XLSX.utils.aoa_to_sheet(summaryData);
      ws1['!cols'] = [
        { wch: 7 }, { wch: 38 }, { wch: 15 }, { wch: 42 }, { wch: 14 }, { wch: 42 }, { wch: 24 },
      ];
      ws1['!merges'] = [
        { s: { r: 0, c: 0 }, e: { r: 0, c: 6 } },
        { s: { r: 1, c: 0 }, e: { r: 1, c: 6 } },
      ];
      global.XLSX.utils.book_append_sheet(wb, ws1, 'Artículos con cruz');

      const detailData = [
        ['DETALLE POR PEDIDO — ARTÍCULOS CON CRUZ O NO ENCONTRADO'],
        [],
        ['Fecha', 'Pedido / Documento', 'Cliente (Negrita Sup. Izq.)', 'Artículo', 'Cantidad', 'Marca'],
      ];
      for (const doc of documents) {
        for (const line of doc.lines || []) {
          if (!line.hasCross || !line.text) continue;
          detailData.push([
            doc.date || '',
            doc.docLabel || '',
            doc.clientName || 'Sin cliente',
            line.text,
            Number(line.qty) || 1,
            'Con cruz / No encontrado',
          ]);
        }
      }
      const ws2 = global.XLSX.utils.aoa_to_sheet(detailData);
      ws2['!cols'] = [
        { wch: 13 }, { wch: 22 }, { wch: 30 }, { wch: 36 }, { wch: 12 }, { wch: 24 },
      ];
      ws2['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 5 } }];
      global.XLSX.utils.book_append_sheet(wb, ws2, 'Detalle por pedido');

      global.XLSX.writeFile(wb, `articulos_con_cruz_${today}.xlsx`);
      return `articulos_con_cruz_${today}.xlsx`;
    }

    // Respaldo CSV UTF-8 con BOM
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csvLines = [
      'ARTÍCULOS CON CRUZ O NO ENCONTRADO',
      ['N.º', 'Artículo', 'Cantidad Total', 'Clientes con cruz', 'Cant. Clientes', 'Desglose por Cliente', 'Estado'].map(esc).join(';'),
      ...consolidatedRows.map((r, i) => [
        i + 1, r.displayName, r.totalQty, r.clientsCsv, r.clientCount, r.clientBreakdown, 'Con cruz / No encontrado',
      ].map(esc).join(';')),
    ];
    const blob = new Blob(['\uFEFF' + csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `articulos_con_cruz_${today}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 400);
    return `articulos_con_cruz_${today}.csv`;
  }

  global.FaltantesExcel = { exportToExcel };
})(window);
