# Control de Faltantes — Artículos con Cruz (OCR automático)

Aplicación web lista para usar en el celular o computadora que:

1. Permite **tomar una foto** con la cámara o subir imágenes de remitos / notas de pedido.
2. Ejecuta **OCR automático en español** en el propio navegador (`Tesseract.js v5`, sin subir fotos a ningún servidor externo).
3. Detecta el **cliente en negrita en la parte superior izquierda** midiendo grosor de trazo, altura y posición.
4. Detecta líneas con **cruz al final (`X`, `✕`, `✗`, `+`, lápiz rojo/azul)** combinando lectura OCR y análisis geométrico de píxeles.
5. **Consolida automáticamente** artículos repetidos entre distintos clientes:
   - **Suma la cantidad total** cuando otro cliente también pide el mismo artículo con cruz.
   - **Agrega el nombre de cada cliente** que tuvo cruz en ese artículo.
6. Exporta una planilla **Excel (`.xlsx`)** con dos hojas:
   - `Artículos con cruz`: resumen consolidado con título **"ARTÍCULOS CON CRUZ O NO ENCONTRADO"** y fórmula `SUM` en el total.
   - `Detalle por pedido`: registro línea por línea de cada documento escaneado.

## Cómo abrirla

Abre el archivo `index.html` directamente en Chrome, Edge o Safari (requiere conexión a internet la primera vez para descargar el modelo OCR en español de Tesseract.js y SheetJS).

Para usar la cámara en dispositivos móviles sin restricciones HTTPS, puedes servir la carpeta localmente:

```bash
python3 -m http.server 8080
```

Luego abre la dirección en tu navegador o publícala en GitHub Pages / Netlify.
