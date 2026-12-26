# Affinity Auto Layout (v5.0)

Scripts en JavaScript para **Affinity Studio** (SDK de scripting oficial) que replican gran parte del flujo de **Auto Layout de Figma** bajo demanda, con vista previa en vivo, memoria de configuración por capa y soporte de historial (`Ctrl + Z` / `⌘Z`).

## Archivos incluidos

| Archivo | Descripción |
| :--- | :--- |
| [`scripts/auto_layout_v5_0.js`](scripts/auto_layout_v5_0.js) | **Herramienta principal con diálogo interactivo** y vista previa en vivo para crear o re-editar layouts. |
| [`scripts/auto_layout_refresh_v5_0.js`](scripts/auto_layout_refresh_v5_0.js) | **Script compañero de 1 clic (sin diálogo)** para recalcular al instante cualquier `Auto Layout Frame` (y sus frames anidados) tras editar textos o mover/agregar capas. |

---

## Características principales (v5.0)

- **Presets rápidos (`ComboBox`)**: *Personalizado*, *Fila de logos*, *Botón*, *Tarjeta*, *Grilla 3×N* y *Barra Nav (Between)*.
- **Auto-detección inicial**: al seleccionar objetos sueltos, detecta la dirección predominante (*Horizontal* o *Vertical*) y calcula el *Gap* promedio real a partir de la distancia total actual.
- **Disposición y espaciado**:
  - Dirección `Horizontal` o `Vertical`.
  - Espaciado `Fijo` (incluye valores **negativos** para superponer avatares/badges) o `Auto (Between)`.
  - Alineación cruzada (`Inicio`, `Centro`, `Fin`), orden por `Posición` o `Panel Capas`, e interruptor para invertir el orden.
  - **Igualar eje cruzado**: `Original`, `Proporcional` (ideal para normalizar filas de logos) o `Estirar` (estilo *Fill*).
  - **Anclaje de 9 puntos (`SpatialAnchor`)**: mantiene fija la esquina, borde o centro elegido al redimensionar.
- **Wrap / Cuadrícula en 3 modos**:
  - `No`, `Por ítems` (cantidad fija por fila/columna) o `Por tamaño` (salto automático al superar un ancho/alto máximo en las unidades del documento).
  - Gap secundario independiente y alineación de líneas (`Inicio`, `Centro`, `Fin`).
- **Contenedor inteligente (`Hug` / `Fijo` + `Padding` + Estilo)**:
  - Ancho y alto independientes en modo `Hug` o `Fijo`.
  - Padding `Uniforme`, `H / V` o `4 Lados` independientes + radio de esquina con curvas Bézier exactas.
  - 4 estilos: `Borde`, `Relleno`, `Tarjeta` e `Invisible`.
  - Selectores nativos de color (`Color relleno`, `Color borde`) y **Grosor de borde editable** con memoria HEX en el preset.
- **Re-edición, excepciones y anidamiento**:
  - **Persistencia en el nombre de capa**: guarda la configuración en una etiqueta `[...]` dentro de `Auto Layout Frame` / `Auto Layout Container` y la precarga al volver a editar.
  - **Excepciones `[abs]` (*Ignore Auto Layout*)**: añade `[abs]` al nombre de cualquier capa dentro del frame para dejarla fija fuera del flujo.
  - **Anidamiento en cascada**: recalcula primero los `Auto Layout Frame` internos (de adentro hacia afuera) y luego acomoda el padre en un solo paso deshacible.

---

## Instalación en Affinity Studio

1. Activa el scripting en **Edición → Ajustes → Scripting → Habilitar Affinity Scripting** (Windows) o **Affinity → Ajustes → Scripting** (macOS).
2. Abre **Ventana → Scripts → Editor de scripts** (o habilita el *Scripting Studio* desde el *Studio Manager*).
3. Crea dos scripts nuevos, pega el contenido de [`scripts/auto_layout_v5_0.js`](scripts/auto_layout_v5_0.js) y [`scripts/auto_layout_refresh_v5_0.js`](scripts/auto_layout_refresh_v5_0.js) y guárdalos en tu **Biblioteca de scripts (*Scripts Library*)** dentro de una categoría (por ejemplo, `Auto Layout`).
4. Haz clic derecho sobre cada script en la Biblioteca y selecciona **Marcar como de confianza (*Mark as Trusted*)**.
5. En tu Studio habitual (*Vector*, *Diseño*, etc.), abre **Ventana → Scripts → Biblioteca de scripts** y acóplalo en un lateral para ejecutar ambos scripts con **un solo clic**.

---

## Guía rápida de uso

### Crear o editar un Auto Layout (`auto_layout_v5_0.js`)
1. Selecciona uno o varios objetos (o selecciona directamente un `Auto Layout Frame` existente para re-editarlo).
2. Haz clic en **Auto Layout v5.0** en tu Biblioteca de scripts.
3. Ajusta los parámetros (o elige un **Preset rápido**) viendo los cambios en tiempo real sobre el lienzo.
4. Activa **Agrupar en capa Frame** si quieres empaquetar los elementos y su contenedor en un `Auto Layout Frame [...]` listo para re-editar o refrescar con 1 clic.
5. Pulsa **Aceptar** (o **Cancelar** para dejar el documento intacto).

### Actualizar en 1 clic (`auto_layout_refresh_v5_0.js`)
1. Modifica el contenido dentro de un `Auto Layout Frame` (edita un texto, cambia un logo, añade o elimina capas).
2. Selecciona el `Auto Layout Frame` (o **cualquier objeto dentro de él**, o varios frames a la vez).
3. Haz **1 clic** en **Auto Layout Refresh v5.0**: toda la jerarquía se recalcula de adentro hacia afuera en un solo paso de Historial (`Ctrl + Z`).

### Trucos útiles
- **Capas flotantes**: nombra una capa como `Badge [abs]` dentro de un `Auto Layout Frame` para que quede fijada fuera del flujo (equivalente a *Ignore auto layout*).
- **No borres la etiqueta `[...]`** en los nombres de `Auto Layout Frame` o `Auto Layout Container`, ya que ahí se almacena la memoria de configuración.

---

## Límites actuales (propios de la API beta de Affinity)

- Se ejecuta bajo demanda (Affinity Scripting no corre en segundo plano ni intercepta eventos en tiempo real).
- La interfaz se muestra como diálogo modal (`Dialog`), ya que el SDK aún no permite registrar paneles acoplables propios en el menú *Ventana*.
