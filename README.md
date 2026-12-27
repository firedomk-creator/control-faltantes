# Control de Faltantes — Artículos con Cruz (OCR por zonas)

Aplicación web móvil lista para abrir e instalar en el celular:
**https://firedomk-creator.github.io/control-faltantes/**

## Zonas configuradas según tu pedido de referencia

| Color | Campo | Ubicación |
|---|---|---|
| Amarillo | **Cliente** | Parte superior izquierda (arriba del CUIT) |
| Azul | **Vendedor** | Parte superior central (arriba de condición fiscal) |
| Verde | **N.º de Pedido** | Esquina superior derecha |
| Rojo | **Área de cruces** | Columnas derechas (`Real` / `Stock` / `Ubicación`) |

Además lee automáticamente:
- **Fecha** del pedido en la franja superior central (`dd/mm/aaaa`).
- **Código**, **Descripción multilínea** (une automáticamente descripciones de 2 o 3 renglones) y **Cantidad** decimal.

## Consolidación y Excel (`.xlsx`)

Cada artículo con cruz en el área roja transfiere **Cliente, Vendedor y N.º de Pedido**, y si otro cliente también tiene cruz en el mismo artículo (por **Código** o descripción), **suma automáticamente la cantidad total** y **agrega el nombre del cliente, pedido y vendedor**.

Exporta un archivo Excel `.xlsx` con dos hojas:
1. **`Artículos con cruz`** — resumen consolidado bajo el título **ARTÍCULOS CON CRUZ O NO ENCONTRADO** con fórmula `SUM`.
2. **`Detalle por pedido`** — auditoría completa con `Fecha`, `N.º de Pedido`, `Cliente`, `Vendedor`, `Código`, `Artículo` y `Cantidad`.
