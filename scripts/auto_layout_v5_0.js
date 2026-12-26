'use strict';

// Auto Layout v5.0 para Affinity Studio
// Incluye todas las mejoras:
// 1. Presets rápidos en ComboBox (Fila de logos, Botón, Tarjeta, Grilla 3xN, Barra Nav).
// 2. Detección automática de dirección y distancia inicial real de la selección.
// 3. Wrap en 3 modos: No / Por ítems / Por tamaño máximo (mm/px).
// 4. Igualar tamaño en eje cruzado: Original / Proporcional (logos) / Estirar (Fill).
// 5. Contenedor Hug o Fijo independiente en Ancho y Alto.
// 6. Anclaje nativo de 9 puntos (SpatialAnchor).
// 7. Colores de relleno y borde + grosor de borde editable con memoria HEX en el preset.
// 8. Excepciones [abs] (Ignore Auto Layout) en el nombre de capa.
// 9. Anidamiento en cascada (recalcula Auto Layout Frames internos de adentro hacia afuera).

const { BlendMode } = require('affinity:common');
const { AddChildNodesCommandBuilder, CompoundCommandBuilder, DocumentCommand, NodeMoveType } = require('/commands.js');
const { Dialog, DialogResult } = require('/dialog.js');
const { Document } = require('/document.js');
const { FillDescriptor } = require('/fills.js');
const { CurveBuilder, PolyCurve, Transform } = require('/geometry.js');
const { LineStyleDescriptor } = require('/linestyle.js');
const { ContainerNodeDefinition, PolyCurveNodeDefinition } = require('/nodes.js');
const { Selection } = require('/selections.js');
const { UnitType } = require('/units.js');
const ColoursMod = require('/colours.js');

let SpatialAnchor = null;
try { SpatialAnchor = require('affinity:dom').SpatialAnchor; } catch (_) {}

let ColourApi = null;
try { ColourApi = require('affinity:colours').ColourApi; } catch (_) {}

const SVG11 = ColoursMod.SVG11;
const Colour = ColoursMod.Colour || null;

const CONTAINER_NAME = "Auto Layout Container";
const FRAME_NAME = "Auto Layout Frame";

// Orden 0..8 de anclaje 3x3
const ANCHOR_COORDS = [
  [0.0, 0.0], [0.5, 0.0], [1.0, 0.0],
  [0.0, 0.5], [0.5, 0.5], [1.0, 0.5],
  [0.0, 1.0], [0.5, 1.0], [1.0, 1.0]
];

function getAnchorEnums() {
  if (!SpatialAnchor) return null;
  return [
    SpatialAnchor.TopLeft, SpatialAnchor.TopCentre, SpatialAnchor.TopRight,
    SpatialAnchor.CentreLeft, SpatialAnchor.Centre, SpatialAnchor.CentreRight,
    SpatialAnchor.BottomLeft, SpatialAnchor.BottomCentre, SpatialAnchor.BottomRight
  ];
}

function indexToAnchorEnum(idx) {
  const enums = getAnchorEnums();
  if (!enums) return 0;
  return enums[Math.max(0, Math.min(8, idx))] ?? enums[0];
}

function anchorEnumToIndex(val) {
  const enums = getAnchorEnums();
  if (!enums) return Number(val) || 0;
  const raw = val?.value ?? val;
  for (let i = 0; i < enums.length; i++) {
    if (enums[i] === val || (enums[i]?.value ?? enums[i]) === raw) return i;
  }
  return 0;
}

function isOk(result) {
  return (result?.value ?? result) == DialogResult.Ok.value;
}

function getNodeName(node) {
  return node?.userDescription || node?.description || node?.name || "";
}

function isFrameNode(node) {
  return Boolean(node && getNodeName(node).startsWith(FRAME_NAME) && node.children);
}

function isContainerNode(node) {
  return Boolean(node && node.isPolyCurveNode && getNodeName(node).startsWith(CONTAINER_NAME));
}

function isAbsoluteNode(node) {
  return /\[abs\]/i.test(getNodeName(node));
}

function setNodeNameCommandOrDirect(doc, node, name, builder) {
  if (!node) return;
  if (typeof DocumentCommand.createSetDescription === 'function') {
    try {
      const cmd = DocumentCommand.createSetDescription(Selection.create(doc, node), name);
      if (builder) builder.addCommand(cmd);
      else doc.executeCommand(cmd);
      return;
    } catch (_) {}
  }
  try { node.userDescription = name; } catch (_) {}
}

// ---- Colores <-> HEX ----

function toByte(v) {
  if (!Number.isFinite(v)) return 0;
  if (v >= 0 && v <= 1 && !Number.isInteger(v)) return Math.max(0, Math.min(255, Math.round(v * 255)));
  return Math.max(0, Math.min(255, Math.round(v)));
}

function colourToHex(col, fallbackHex) {
  if (!col) return fallbackHex;
  let rgba = null;
  try {
    if (typeof col.getRGBA8 === 'function') rgba = col.getRGBA8(true, null);
    else if (ColourApi && typeof ColourApi.getRGBA8 === 'function') rgba = ColourApi.getRGBA8(col, true, null);
  } catch (_) {}
  if (!rgba) return fallbackHex;
  const r = toByte(rgba.r);
  const g = toByte(rgba.g);
  const b = toByte(rgba.b);
  const a = rgba.alpha !== undefined ? toByte(rgba.alpha) : 255;
  const hex2 = n => n.toString(16).padStart(2, '0');
  return a < 255 ? `${hex2(r)}${hex2(g)}${hex2(b)}${hex2(a)}` : `${hex2(r)}${hex2(g)}${hex2(b)}`;
}

function hexToColour(hex, fallbackColour) {
  if (typeof hex !== 'string') return fallbackColour;
  const clean = hex.replace(/^#/, '').trim();
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(clean)) return fallbackColour;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const alpha = clean.length === 8 ? parseInt(clean.slice(6, 8), 16) : 255;
  const payload = { r, g, b, alpha };
  try {
    if (Colour && typeof Colour.createRGBA8 === 'function') return Colour.createRGBA8(payload);
    if (ColourApi && typeof ColourApi.createRGBA8 === 'function') return ColourApi.createRGBA8(payload);
  } catch (_) {}
  return fallbackColour;
}

// ---- Presets en nombre de capa ----

function encodePreset(opts) {
  const r = n => Math.round(n * 100) / 100;
  const fc = colourToHex(opts.fillColour, 'f5f5f5');
  const sc = colourToHex(opts.strokeColour, '000000');
  return [
    `d=${opts.isHorizontal ? 0 : 1}`,
    `gm=${opts.autoGap ? 1 : 0}`,
    `g=${r(opts.gap)}`,
    `a=${opts.align}`,
    `eq=${opts.equalizeMode}`,
    `la=${opts.lineAlign}`,
    `an=${opts.anchorIndex}`,
    `om=${opts.orderByLayers ? 1 : 0}`,
    `rv=${opts.reverse ? 1 : 0}`,
    `wm=${opts.wrapMode}`,
    `pl=${opts.perLine}`,
    `ms=${r(opts.maxWrapSize)}`,
    `cg=${r(opts.crossGap)}`,
    `c=${opts.addContainer ? 1 : 0}`,
    `kw=${opts.widthMode}`,
    `fw=${r(opts.fixedWidth)}`,
    `kh=${opts.heightMode}`,
    `fh=${r(opts.fixedHeight)}`,
    `pm=${opts.padMode}`,
    `p=${r(opts.padTop)},${r(opts.padRight)},${r(opts.padBottom)},${r(opts.padLeft)}`,
    `r=${r(opts.radius)}`,
    `st=${opts.containerStyle}`,
    `sw=${r(opts.strokeWeight)}`,
    `fc=${fc}`,
    `sc=${sc}`,
    `nc=${opts.cascadeNested ? 1 : 0}`,
    `v=${opts.useVisible ? 1 : 0}`
  ].join(';');
}

function parsePreset(name, doc) {
  const match = name.match(/\[([^\]]+)\]/);
  if (!match) return null;
  const data = {};
  for (const part of match[1].split(';')) {
    const [k, v] = part.split('=');
    if (k && v !== undefined) data[k] = v;
  }
  const num = (key, fallback) => {
    if (data[key] === undefined) return fallback;
    const n = Number(data[key]);
    return Number.isFinite(n) ? n : fallback;
  };
  const pads = (data.p || "24,24,24,24").split(',').map(v => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 24;
  });
  const pt = (doc?.dpi || 72) / 72;

  // Compatibilidad con presets v4.x (w=1 -> wm=1)
  const wrapMode = data.wm !== undefined ? num('wm', 0) : (data.w === '1' ? 1 : 0);

  return {
    direction: num('d', 0),
    gapMode: num('gm', 0),
    gap: num('g', 16),
    align: num('a', 1),
    equalizeMode: num('eq', 0),
    lineAlign: num('la', 0),
    anchorIndex: num('an', 0),
    orderMode: num('om', 0),
    reverse: data.rv === '1',
    wrapMode,
    perLine: Math.max(1, Math.round(num('pl', 3))),
    maxWrapSize: Math.max(1, num('ms', 300 * pt)),
    crossGap: num('cg', 16),
    addContainer: data.c !== '0',
    widthMode: num('kw', 0),
    fixedWidth: Math.max(1, num('fw', 200 * pt)),
    heightMode: num('kh', 0),
    fixedHeight: Math.max(1, num('fh', 100 * pt)),
    padMode: num('pm', 0),
    padTop: pads[0] ?? 24,
    padRight: pads[1] ?? 24,
    padBottom: pads[2] ?? 24,
    padLeft: pads[3] ?? 24,
    radius: num('r', 0),
    containerStyle: num('st', 0),
    strokeWeight: num('sw', 1 * pt),
    fillHex: data.fc || 'f5f5f5',
    strokeHex: data.sc || '000000',
    cascadeNested: data.nc !== '0',
    useVisible: data.v === '1'
  };
}

function presetToOpts(p) {
  const pm = p.padMode;
  const pTop = p.padTop;
  const pRight = pm == 0 ? pTop : p.padRight;
  const pBottom = pm == 2 ? p.padBottom : pTop;
  const pLeft = pm == 2 ? p.padLeft : pRight;
  return {
    isHorizontal: p.direction == 0,
    autoGap: p.gapMode == 1,
    gap: p.gap,
    align: p.align,
    equalizeMode: p.equalizeMode,
    lineAlign: p.lineAlign,
    anchorIndex: p.anchorIndex,
    orderByLayers: p.orderMode == 1,
    reverse: p.reverse,
    wrapMode: p.wrapMode,
    perLine: p.perLine,
    maxWrapSize: p.maxWrapSize,
    crossGap: p.crossGap,
    addContainer: p.addContainer,
    widthMode: p.widthMode,
    fixedWidth: p.fixedWidth,
    heightMode: p.heightMode,
    fixedHeight: p.fixedHeight,
    padMode: pm,
    padTop: pTop,
    padRight: pRight,
    padBottom: pBottom,
    padLeft: pLeft,
    radius: p.radius,
    applyStyleExisting: false,
    containerStyle: p.containerStyle,
    strokeWeight: p.strokeWeight,
    fillColour: hexToColour(p.fillHex, SVG11.whitesmoke),
    strokeColour: hexToColour(p.strokeHex, SVG11.black),
    groupFrame: false,
    cascadeNested: p.cascadeNested,
    useVisible: p.useVisible
  };
}

// ---- Detección inicial ----

function unionBoxes(boxes) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of boxes) {
    if (!b) continue;
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  if (minX === Infinity) return { x: 0, y: 0, width: 100, height: 100 };
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function detectInitialLayout(snapshots, existingContainerBox, doc) {
  const pt = (doc?.dpi || 72) / 72;
  const boxes = snapshots.map(s => s.base);
  const bounds = unionBoxes(boxes);
  const defW = existingContainerBox ? existingContainerBox.width : bounds.width + 48;
  const defH = existingContainerBox ? existingContainerBox.height : bounds.height + 48;

  if (!snapshots || snapshots.length < 2) {
    return {
      direction: 0,
      gap: 16,
      crossGap: 16,
      maxWrapSize: Math.max(10 * pt, bounds.width),
      fixedWidth: Math.max(10 * pt, defW),
      fixedHeight: Math.max(10 * pt, defH)
    };
  }

  const centersX = boxes.map(b => b.x + b.width / 2);
  const centersY = boxes.map(b => b.y + b.height / 2);
  const spreadX = Math.max(...centersX) - Math.min(...centersX);
  const spreadY = Math.max(...centersY) - Math.min(...centersY);
  const isHorizontal = spreadX >= spreadY;

  const start = Math.min(...boxes.map(b => isHorizontal ? b.x : b.y));
  const end = Math.max(...boxes.map(b => isHorizontal ? (b.x + b.width) : (b.y + b.height)));
  const totalSpan = end - start;
  const sizes = boxes.map(b => isHorizontal ? b.width : b.height);
  const sumSizes = sizes.reduce((acc, v) => acc + v, 0);
  const maxSingleSize = Math.max(...sizes);

  let cleanGap = 16;
  if (!(totalSpan <= maxSingleSize + 1e-3 && spreadX < 1e-2 && spreadY < 1e-2)) {
    const avgGap = (totalSpan - sumSizes) / (boxes.length - 1);
    cleanGap = Math.abs(avgGap) < 1e-3 ? 0 : Math.round(avgGap * 100) / 100;
  }

  return {
    direction: isHorizontal ? 0 : 1,
    gap: cleanGap,
    crossGap: cleanGap >= 0 ? cleanGap : 16,
    maxWrapSize: Math.max(10 * pt, isHorizontal ? bounds.width : bounds.height),
    fixedWidth: Math.max(10 * pt, defW),
    fixedHeight: Math.max(10 * pt, defH)
  };
}

// ---- Geometría y ordenamiento ----

function createRoundedRectCurve(x, y, w, h, radius) {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  const x2 = x + w;
  const y2 = y + h;

  if (r <= 1e-4) {
    return CurveBuilder.create()
      .beginXY(x, y)
      .addBezierXY(x, y, x2, y, x2, y)
      .addBezierXY(x2, y, x2, y2, x2, y2)
      .addBezierXY(x2, y2, x, y2, x, y2)
      .addBezierXY(x, y2, x, y, x, y)
      .close()
      .createCurve();
  }

  const k = 0.5522847498 * r;
  return CurveBuilder.create()
    .beginXY(x + r, y)
    .addBezierXY(x + r, y, x2 - r, y, x2 - r, y)
    .addBezierXY(x2 - r + k, y, x2, y + r - k, x2, y + r)
    .addBezierXY(x2, y + r, x2, y2 - r, x2, y2 - r)
    .addBezierXY(x2, y2 - r + k, x2 - r + k, y2, x2 - r, y2)
    .addBezierXY(x2 - r, y2, x + r, y2, x + r, y2)
    .addBezierXY(x + r - k, y2, x, y2 - r + k, x, y2 - r)
    .addBezierXY(x, y2 - r, x, y + r, x, y + r)
    .addBezierXY(x, y + r - k, x + r - k, y, x + r, y)
    .close()
    .createCurve();
}

function getLayerOrderMap(nodes) {
  const parent = nodes[0]?.parent;
  if (!parent) return new Map();
  const siblings = parent.children.toArray();
  const total = siblings.length;
  const map = new Map();
  siblings.forEach((s, idx) => {
    const match = nodes.find(n => n.isSameNode(s));
    if (match) map.set(match, total - 1 - idx);
  });
  return map;
}

function findBottomNode(nodes) {
  const parent = nodes[0]?.parent;
  if (!parent) return nodes[0];
  const siblings = parent.children.toArray();
  for (const s of siblings) {
    if (nodes.some(n => n.isSameNode(s))) return s;
  }
  return nodes[0];
}

function sortItems(items, opts) {
  if (opts.orderByLayers) {
    items.sort((a, b) => a.layerIndex - b.layerIndex);
  } else if (opts.wrapMode != 0) {
    const avgCross = items.reduce(
      (acc, i) => acc + (opts.isHorizontal ? i.box.height : i.box.width), 0
    ) / Math.max(1, items.length);
    const tol = Math.max(4, avgCross * 0.45);

    items.sort((a, b) => {
      if (opts.isHorizontal) {
        const dy = a.box.y - b.box.y;
        return Math.abs(dy) > tol ? dy : (a.box.x - b.box.x);
      }
      const dx = a.box.x - b.box.x;
      return Math.abs(dx) > tol ? dx : (a.box.y - b.box.y);
    });
  } else {
    items.sort((a, b) => {
      if (opts.isHorizontal) return (a.box.x - b.box.x) || (a.box.y - b.box.y);
      return (a.box.y - b.box.y) || (a.box.x - b.box.x);
    });
  }

  if (opts.reverse) items.reverse();
}

function resolveContainerAppearance(doc, opts) {
  const pt = doc.dpi / 72;
  const noFill = FillDescriptor.createNone();
  const fillCol = opts.fillColour || SVG11.whitesmoke;
  const strokeCol = opts.strokeColour || SVG11.black;
  const weight = Math.max(0, Number.isFinite(opts.strokeWeight) ? opts.strokeWeight : 1 * pt);

  let fill = noFill;
  let strokeFill = noFill;
  let strokeStyle = LineStyleDescriptor.createDefault(0);

  if (opts.containerStyle == 0) {
    strokeFill = FillDescriptor.createSolid(strokeCol, BlendMode.Normal);
    strokeStyle = LineStyleDescriptor.createDefault(weight);
  } else if (opts.containerStyle == 1) {
    fill = FillDescriptor.createSolid(fillCol, BlendMode.Normal);
  } else if (opts.containerStyle == 2) {
    fill = FillDescriptor.createSolid(fillCol, BlendMode.Normal);
    strokeFill = FillDescriptor.createSolid(strokeCol, BlendMode.Normal);
    strokeStyle = LineStyleDescriptor.createDefault(weight);
  }

  return { fill, strokeFill, strokeStyle, noFill };
}

function createContainerDefinition(doc, poly, opts) {
  const { fill, strokeFill, strokeStyle, noFill } = resolveContainerAppearance(doc, opts);
  const def = PolyCurveNodeDefinition.create(poly, fill, strokeFill, strokeStyle, noFill);
  def.userDescription = `${CONTAINER_NAME} [${encodePreset(opts)}]`;
  return def;
}

// ---- Captura recursiva de snapshots (para cascada anidada) ----

function captureFrameTree(nodes, doc, existingContainer) {
  const layerMap = getLayerOrderMap(nodes);
  return nodes.map((node, idx) => {
    const entry = {
      node,
      layerIndex: layerMap.has(node) ? layerMap.get(node) : idx,
      base: node.getSpreadBaseBox(),
      visible: node.getSpreadVisibleBox(),
      nested: null
    };

    if (isFrameNode(node)) {
      const children = node.children.toArray();
      const childContainer = children.find(n => isContainerNode(n)) || null;
      const childFlowNodes = children.filter(n =>
        (!childContainer || !n.isSameNode(childContainer)) && !isAbsoluteNode(n)
      );
      if (childFlowNodes.length > 0) {
        const childPreset =
          parsePreset(getNodeName(node), doc) ||
          (childContainer && parsePreset(getNodeName(childContainer), doc)) ||
          null;
        const childContainerBox = childContainer ? childContainer.getSpreadBaseBox() : null;
        const childSnapshots = captureFrameTree(childFlowNodes, doc, childContainer);
        const childDetected = detectInitialLayout(childSnapshots, childContainerBox, doc);
        const childOpts = childPreset
          ? presetToOpts(childPreset)
          : presetToOpts({
              direction: childDetected.direction,
              gapMode: 0,
              gap: childDetected.gap,
              align: 1,
              equalizeMode: 0,
              lineAlign: 0,
              anchorIndex: 0,
              orderMode: 0,
              reverse: false,
              wrapMode: 0,
              perLine: 3,
              maxWrapSize: childDetected.maxWrapSize,
              crossGap: childDetected.crossGap,
              addContainer: childContainer != null,
              widthMode: 0,
              fixedWidth: childDetected.fixedWidth,
              heightMode: 0,
              fixedHeight: childDetected.fixedHeight,
              padMode: 0,
              padTop: 24,
              padRight: 24,
              padBottom: 24,
              padLeft: 24,
              radius: 0,
              containerStyle: 0,
              strokeWeight: (doc.dpi || 72) / 72,
              fillHex: 'f5f5f5',
              strokeHex: '000000',
              cascadeNested: true,
              useVisible: false
            });

        entry.nested = {
          frameNode: node,
          existingContainer: childContainer,
          existingContainerBox: childContainerBox,
          snapshots: childSnapshots,
          opts: childOpts
        };
      }
    }

    return entry;
  });
}

// ---- Motor puro de cálculo (soporta cascada, wrap por tamaño, equalize, hug/fijo y anclaje 9 pts) ----

function solveLayoutPlan(snapshots, existingContainer, existingContainerBox, opts, cascadeNested) {
  const nestedPlans = [];

  // 1. Si hay Auto Layout Frames anidados y la cascada está activa, resolverlos primero
  const items = snapshots.map(s => {
    let box = opts.useVisible ? s.visible : s.base;
    if (cascadeNested && s.nested) {
      const subPlan = solveLayoutPlan(
        s.nested.snapshots,
        s.nested.existingContainer,
        s.nested.existingContainerBox,
        s.nested.opts,
        true
      );
      nestedPlans.push(subPlan);
      box = subPlan.resultBounds;
    }
    return {
      node: s.node,
      layerIndex: s.layerIndex,
      box
    };
  });

  sortItems(items, opts);

  const origItemsBounds = unionBoxes(items.map(i => i.box));
  const origRefBox = existingContainerBox || origItemsBounds;
  const startX = origItemsBounds.x;
  const startY = origItemsBounds.y;

  const mainFixed = opts.addContainer && (opts.isHorizontal ? opts.widthMode == 1 : opts.heightMode == 1);
  const crossFixed = opts.addContainer && (opts.isHorizontal ? opts.heightMode == 1 : opts.widthMode == 1);

  const mainPadStart = opts.isHorizontal ? opts.padLeft : opts.padTop;
  const mainPadEnd = opts.isHorizontal ? opts.padRight : opts.padBottom;
  const crossPadStart = opts.isHorizontal ? opts.padTop : opts.padLeft;
  const crossPadEnd = opts.isHorizontal ? opts.padBottom : opts.padRight;

  const fixedMainSize = opts.isHorizontal ? opts.fixedWidth : opts.fixedHeight;
  const fixedCrossSize = opts.isHorizontal ? opts.fixedHeight : opts.fixedWidth;
  const fixedInnerMain = mainFixed ? Math.max(1, fixedMainSize - mainPadStart - mainPadEnd) : null;
  const fixedInnerCross = crossFixed ? Math.max(1, fixedCrossSize - crossPadStart - crossPadEnd) : null;

  // 2. Igualar tamaño en eje cruzado (Original / Proporcional / Estirar)
  const rawMaxCross = Math.max(
    1,
    ...items.map(i => opts.isHorizontal ? i.box.height : i.box.width)
  );
  const targetCross = (crossFixed && opts.wrapMode == 0 && fixedInnerCross !== null)
    ? fixedInnerCross
    : rawMaxCross;

  const sizedItems = items.map(item => {
    const b = item.box;
    let sx = 1, sy = 1;
    let newW = b.width;
    let newH = b.height;

    if (opts.equalizeMode == 1 && b.width > 1e-4 && b.height > 1e-4) {
      // Proporcional (ideal para logos e íconos)
      const ratio = opts.isHorizontal ? (targetCross / b.height) : (targetCross / b.width);
      sx = ratio;
      sy = ratio;
      newW = b.width * ratio;
      newH = b.height * ratio;
    } else if (opts.equalizeMode == 2 && b.width > 1e-4 && b.height > 1e-4) {
      // Estirar solo eje cruzado (Fill)
      if (opts.isHorizontal) {
        sy = targetCross / b.height;
        newH = targetCross;
      } else {
        sx = targetCross / b.width;
        newW = targetCross;
      }
    }

    return {
      node: item.node,
      box: b,
      sx,
      sy,
      newW,
      newH
    };
  });

  // 3. Agrupar en líneas (No / Por ítems / Por tamaño máximo)
  const lines = [];
  if (opts.wrapMode == 1) {
    const chunk = Math.max(1, opts.perLine);
    for (let i = 0; i < sizedItems.length; i += chunk) {
      lines.push(sizedItems.slice(i, i + chunk));
    }
  } else if (opts.wrapMode == 2) {
    const maxLimit = Math.max(1, opts.maxWrapSize);
    let currentLine = [];
    let currentMain = 0;
    const stepGap = opts.autoGap ? 0 : opts.gap;

    for (const it of sizedItems) {
      const itMain = opts.isHorizontal ? it.newW : it.newH;
      const nextMain = currentLine.length === 0 ? itMain : (currentMain + stepGap + itMain);
      if (currentLine.length > 0 && nextMain > maxLimit + 1e-3) {
        lines.push(currentLine);
        currentLine = [it];
        currentMain = itMain;
      } else {
        currentLine.push(it);
        currentMain = nextMain;
      }
    }
    if (currentLine.length > 0) lines.push(currentLine);
  } else {
    lines.push(sizedItems);
  }

  // 4. Determinar span principal para Auto (Between) y contenedor Fijo
  let totalMainSpan = opts.isHorizontal ? origItemsBounds.width : origItemsBounds.height;
  if (mainFixed && fixedInnerMain !== null) {
    totalMainSpan = fixedInnerMain;
  } else if (existingContainerBox) {
    const innerSpan = opts.isHorizontal
      ? (existingContainerBox.width - opts.padLeft - opts.padRight)
      : (existingContainerBox.height - opts.padTop - opts.padBottom);
    if (innerSpan > 0) totalMainSpan = innerSpan;
  } else if (opts.wrapMode == 2) {
    totalMainSpan = Math.max(totalMainSpan, opts.maxWrapSize);
  }

  const lineMetrics = lines.map(line => {
    const thickness = Math.max(
      ...line.map(i => opts.isHorizontal ? i.newH : i.newW)
    );
    const sumMain = line.reduce(
      (acc, i) => acc + (opts.isHorizontal ? i.newW : i.newH), 0
    );
    let lineGap = opts.gap;
    if (opts.autoGap && line.length > 1) {
      lineGap = Math.max(0, (totalMainSpan - sumMain) / (line.length - 1));
    }
    const lineMainLength = sumMain + Math.max(0, line.length - 1) * lineGap;
    return { line, thickness, lineGap, lineMainLength };
  });

  const naturalMaxMain = Math.max(...lineMetrics.map(m => m.lineMainLength));
  const referenceMainSpan = (mainFixed && fixedInnerMain !== null)
    ? Math.max(fixedInnerMain, naturalMaxMain)
    : naturalMaxMain;

  // 5. Calcular posiciones relativas de cada ítem
  const placements = [];
  let crossCursor = opts.isHorizontal ? startY : startX;
  let minX = Infinity, minY = Infinity;
  let maxX = -Infinity, maxY = -Infinity;

  for (const { line, thickness, lineGap, lineMainLength } of lineMetrics) {
    const effectiveThickness = (crossFixed && lines.length === 1 && fixedInnerCross !== null)
      ? Math.max(thickness, fixedInnerCross)
      : thickness;

    let lineMainOffset = 0;
    if (!opts.autoGap && (opts.wrapMode != 0 || mainFixed)) {
      const containerMainSpace = (mainFixed && fixedInnerMain !== null) ? fixedInnerMain : referenceMainSpan;
      if (opts.lineAlign == 1) lineMainOffset = (containerMainSpace - lineMainLength) / 2;
      else if (opts.lineAlign == 2) lineMainOffset = (containerMainSpace - lineMainLength);
    }

    let mainCursor = (opts.isHorizontal ? startX : startY) + lineMainOffset;

    for (const item of line) {
      let targetX, targetY;
      if (opts.isHorizontal) {
        targetX = mainCursor;
        if (opts.align == 0) targetY = crossCursor;
        else if (opts.align == 1) targetY = crossCursor + (effectiveThickness - item.newH) / 2;
        else targetY = crossCursor + (effectiveThickness - item.newH);
        mainCursor += item.newW + lineGap;
      } else {
        targetY = mainCursor;
        if (opts.align == 0) targetX = crossCursor;
        else if (opts.align == 1) targetX = crossCursor + (effectiveThickness - item.newW) / 2;
        else targetX = crossCursor + (effectiveThickness - item.newW);
        mainCursor += item.newH + lineGap;
      }

      minX = Math.min(minX, targetX);
      minY = Math.min(minY, targetY);
      maxX = Math.max(maxX, targetX + item.newW);
      maxY = Math.max(maxY, targetY + item.newH);

      placements.push({ item, targetX, targetY });
    }

    crossCursor += effectiveThickness + opts.crossGap;
  }

  // 6. Calcular rectángulo del contenedor (Hug o Fijo)
  const contentBox = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  let containerRect = null;

  if (opts.addContainer && minX < Infinity) {
    let rx = minX - opts.padLeft;
    let ry = minY - opts.padTop;
    let rw = contentBox.width + opts.padLeft + opts.padRight;
    let rh = contentBox.height + opts.padTop + opts.padBottom;

    if (opts.widthMode == 1) {
      const targetW = Math.max(1, opts.fixedWidth);
      const innerW = targetW - opts.padLeft - opts.padRight;
      if (opts.isHorizontal) {
        rx = startX - opts.padLeft;
      } else {
        let extra = innerW - contentBox.width;
        if (opts.align == 1) rx = minX - opts.padLeft - extra / 2;
        else if (opts.align == 2) rx = minX - opts.padLeft - extra;
      }
      rw = targetW;
    }

    if (opts.heightMode == 1) {
      const targetH = Math.max(1, opts.fixedHeight);
      const innerH = targetH - opts.padTop - opts.padBottom;
      if (!opts.isHorizontal) {
        ry = startY - opts.padTop;
      } else {
        let extra = innerH - contentBox.height;
        if (opts.align == 1) ry = minY - opts.padTop - extra / 2;
        else if (opts.align == 2) ry = minY - opts.padTop - extra;
      }
      rh = targetH;
    }

    containerRect = { x: rx, y: ry, width: rw, height: rh };
  }

  // 7. Aplicar anclaje de 9 puntos comparando origRefBox vs finalBox
  const finalBoxBeforeAnchor = containerRect || contentBox;
  const [ax, ay] = ANCHOR_COORDS[Math.max(0, Math.min(8, opts.anchorIndex || 0))];
  const shiftX = (origRefBox.x + origRefBox.width * ax) - (finalBoxBeforeAnchor.x + finalBoxBeforeAnchor.width * ax);
  const shiftY = (origRefBox.y + origRefBox.height * ay) - (finalBoxBeforeAnchor.y + finalBoxBeforeAnchor.height * ay);

  const finalPlacements = placements.map(p => ({
    node: p.item.node,
    bx: p.item.box.x,
    by: p.item.box.y,
    sx: p.item.sx,
    sy: p.item.sy,
    targetX: p.targetX + shiftX,
    targetY: p.targetY + shiftY
  }));

  if (containerRect) {
    containerRect = {
      x: containerRect.x + shiftX,
      y: containerRect.y + shiftY,
      width: containerRect.width,
      height: containerRect.height
    };
  }

  const resultBounds = containerRect || {
    x: contentBox.x + shiftX,
    y: contentBox.y + shiftY,
    width: contentBox.width,
    height: contentBox.height
  };

  return {
    nestedPlans,
    placements: finalPlacements,
    containerRect,
    existingContainer,
    opts,
    resultBounds
  };
}

// ---- Emisión de comandos en un solo CompoundCommandBuilder ----

function emitPlanCommands(doc, plan, builder, isPreview, isRoot) {
  let hasActions = false;
  let createsNewContainer = false;

  // Primero emitir planes anidados (bottom-up)
  for (const sub of plan.nestedPlans) {
    const res = emitPlanCommands(doc, sub, builder, isPreview, false);
    if (res.hasActions) hasActions = true;
  }

  // Transformaciones de los elementos de este nivel
  for (const p of plan.placements) {
    const sel = Selection.create(doc, p.node);
    const hasScale = Math.abs(p.sx - 1) > 1e-4 || Math.abs(p.sy - 1) > 1e-4;

    if (hasScale && typeof Transform.createScale === 'function') {
      // Llevar esquina sup-izq al origen -> escalar -> llevar a destino final
      builder.addCommand(DocumentCommand.createTransform(sel, Transform.createTranslate(-p.bx, -p.by), { mergeable: false }));
      builder.addCommand(DocumentCommand.createTransform(sel, Transform.createScale(p.sx, p.sy), { mergeable: false }));
      builder.addCommand(DocumentCommand.createTransform(sel, Transform.createTranslate(p.targetX, p.targetY), { mergeable: false }));
      hasActions = true;
    } else {
      const dx = p.targetX - p.bx;
      const dy = p.targetY - p.by;
      if (Math.abs(dx) > 1e-4 || Math.abs(dy) > 1e-4) {
        builder.addCommand(
          DocumentCommand.createTransform(sel, Transform.createTranslate(dx, dy), { mergeable: false })
        );
        hasActions = true;
      }
    }
  }

  // Contenedor (actualizar existente o crear nuevo si es el nivel raíz)
  if (plan.containerRect) {
    const rc = plan.containerRect;
    const poly = PolyCurve.create();
    poly.addCurve(createRoundedRectCurve(rc.x, rc.y, rc.width, rc.height, plan.opts.radius));

    if (plan.existingContainer) {
      builder.addCommand(
        DocumentCommand.createSetCurves(plan.existingContainer.curvesInterface, poly)
      );
      if (isRoot && plan.opts.applyStyleExisting) {
        const { fill, strokeFill, strokeStyle } = resolveContainerAppearance(doc, plan.opts);
        const containerSel = Selection.create(doc, plan.existingContainer);
        if (typeof DocumentCommand.createSetBrushFill === 'function') {
          try { builder.addCommand(DocumentCommand.createSetBrushFill(containerSel, fill)); } catch (_) {}
        }
        if (typeof DocumentCommand.createSetPenFill === 'function') {
          try { builder.addCommand(DocumentCommand.createSetPenFill(containerSel, strokeFill)); } catch (_) {}
        }
        if (typeof DocumentCommand.createSetLineStyleDescriptor === 'function') {
          try { builder.addCommand(DocumentCommand.createSetLineStyleDescriptor(containerSel, strokeStyle)); } catch (_) {}
        }
      }
      hasActions = true;
    } else if (isRoot) {
      const def = createContainerDefinition(doc, poly, plan.opts);
      const addBuilder = AddChildNodesCommandBuilder.create();
      const targetParent = plan.placements[0]?.node?.parent;
      if (targetParent && typeof addBuilder.setInsertionTarget === 'function') {
        try { addBuilder.setInsertionTarget(targetParent); } catch (_) {}
      }
      addBuilder.addNode(def);
      builder.addCommand(addBuilder.createCommand(!isPreview));
      createsNewContainer = true;
      hasActions = true;
    }
  }

  return { hasActions, createsNewContainer };
}

function createAutoLayoutCommand(doc, snapshots, existingContainer, existingContainerBox, originalSelection, opts, isPreview) {
  const plan = solveLayoutPlan(snapshots, existingContainer, existingContainerBox, opts, opts.cascadeNested);
  const builder = CompoundCommandBuilder.create();
  const { hasActions, createsNewContainer } = emitPlanCommands(doc, plan, builder, isPreview, true);

  if (!hasActions) return null;

  if (!createsNewContainer || isPreview) {
    builder.addCommand(DocumentCommand.createSetSelection(originalSelection));
  }
  return builder.createCommand();
}

// ---- Presets rápidos ----

function getQuickPresets(doc) {
  const pt = doc.dpi / 72;
  return [
    null, // 0: Personalizado
    {
      // 1: Fila de logos
      direction: 0, gapMode: 0, gap: 18 * pt, align: 1, equalizeMode: 1,
      wrapMode: 0, perLine: 3, crossGap: 18 * pt, lineAlign: 0,
      addContainer: true, widthMode: 0, heightMode: 0,
      padMode: 0, padTop: 0, padRight: 0, padBottom: 0, padLeft: 0,
      radius: 0, containerStyle: 3, strokeWeight: 1 * pt,
      fillHex: 'f5f5f5', strokeHex: '000000'
    },
    {
      // 2: Botón
      direction: 0, gapMode: 0, gap: 8 * pt, align: 1, equalizeMode: 0,
      wrapMode: 0, perLine: 3, crossGap: 8 * pt, lineAlign: 0,
      addContainer: true, widthMode: 0, heightMode: 0,
      padMode: 1, padTop: 10 * pt, padRight: 20 * pt, padBottom: 10 * pt, padLeft: 20 * pt,
      radius: 8 * pt, containerStyle: 1, strokeWeight: 1 * pt,
      fillHex: '111827', strokeHex: '111827'
    },
    {
      // 3: Tarjeta
      direction: 1, gapMode: 0, gap: 12 * pt, align: 0, equalizeMode: 0,
      wrapMode: 0, perLine: 3, crossGap: 12 * pt, lineAlign: 0,
      addContainer: true, widthMode: 0, heightMode: 0,
      padMode: 0, padTop: 20 * pt, padRight: 20 * pt, padBottom: 20 * pt, padLeft: 20 * pt,
      radius: 12 * pt, containerStyle: 2, strokeWeight: 1 * pt,
      fillHex: 'ffffff', strokeHex: 'd1d5db'
    },
    {
      // 4: Grilla 3xN
      direction: 0, gapMode: 0, gap: 16 * pt, align: 0, equalizeMode: 0,
      wrapMode: 1, perLine: 3, crossGap: 16 * pt, lineAlign: 0,
      addContainer: true, widthMode: 0, heightMode: 0,
      padMode: 0, padTop: 0, padRight: 0, padBottom: 0, padLeft: 0,
      radius: 0, containerStyle: 3, strokeWeight: 1 * pt,
      fillHex: 'f5f5f5', strokeHex: '000000'
    },
    {
      // 5: Barra Nav (Between)
      direction: 0, gapMode: 1, gap: 16 * pt, align: 1, equalizeMode: 0,
      wrapMode: 0, perLine: 3, crossGap: 16 * pt, lineAlign: 0,
      addContainer: true, widthMode: 0, heightMode: 0,
      padMode: 1, padTop: 14 * pt, padRight: 24 * pt, padBottom: 14 * pt, padLeft: 24 * pt,
      radius: 0, containerStyle: 1, strokeWeight: 1 * pt,
      fillHex: 'f8fafc', strokeHex: 'e2e8f0'
    }
  ];
}

function applyQuickPresetToDialog(dlg, presetIdx, doc) {
  const presets = getQuickPresets(doc);
  const q = presets[presetIdx];
  if (!q) return;

  dlg.direction.selectedIndex = q.direction;
  dlg.gapMode.selectedIndex = q.gapMode;
  dlg.gap.value = q.gap;
  dlg.align.selectedIndex = q.align;
  dlg.equalizeMode.selectedIndex = q.equalizeMode;
  dlg.wrapMode.selectedIndex = q.wrapMode;
  dlg.perLine.value = q.perLine;
  dlg.crossGap.value = q.crossGap;
  dlg.lineAlign.selectedIndex = q.lineAlign;
  dlg.addContainer.value = q.addContainer;
  dlg.widthMode.selectedIndex = q.widthMode;
  dlg.heightMode.selectedIndex = q.heightMode;
  dlg.padMode.selectedIndex = q.padMode;
  dlg.padTop.value = q.padTop;
  dlg.padRight.value = q.padRight;
  dlg.padBottom.value = q.padBottom;
  dlg.padLeft.value = q.padLeft;
  dlg.radius.value = q.radius;
  dlg.containerStyle.selectedIndex = q.containerStyle;
  dlg.strokeWeight.value = q.strokeWeight;
  dlg.fillColour.value = hexToColour(q.fillHex, SVG11.whitesmoke);
  dlg.strokeColour.value = hexToColour(q.strokeHex, SVG11.black);
  if (dlg.applyStyleExisting) dlg.applyStyleExisting.value = true;
}

// ---- Diálogo ----

function buildDialog(doc, hasExistingContainer, hasExistingFrame, hasNestedFrames, ignoredAbsCount, preset, detected) {
  const pt = doc.dpi / 72;
  const det = detected || {
    direction: 0, gap: 16, crossGap: 16,
    maxWrapSize: 300 * pt, fixedWidth: 200 * pt, fixedHeight: 100 * pt
  };

  const p = preset || {
    direction: det.direction,
    gapMode: 0,
    gap: det.gap,
    align: 1,
    equalizeMode: 0,
    lineAlign: 0,
    anchorIndex: 0,
    orderMode: 0,
    reverse: false,
    wrapMode: 0,
    perLine: 3,
    maxWrapSize: det.maxWrapSize,
    crossGap: det.crossGap,
    addContainer: true,
    widthMode: 0,
    fixedWidth: det.fixedWidth,
    heightMode: 0,
    fixedHeight: det.fixedHeight,
    padMode: 0,
    padTop: 24,
    padRight: 24,
    padBottom: 24,
    padLeft: 24,
    radius: 0,
    containerStyle: 0,
    strokeWeight: 1 * pt,
    fillHex: 'f5f5f5',
    strokeHex: '000000',
    cascadeNested: true,
    useVisible: false
  };

  const title = (hasExistingContainer || hasExistingFrame)
    ? "Auto Layout v5.0 (Editando)"
    : "Auto Layout v5.0";
  const dlg = Dialog.create(title);

  const leftCol = dlg.addColumn();
  const rightCol = dlg.addColumn();

  // Presets rápidos
  const presetGrp = leftCol.addGroup("Presets rápidos");
  dlg.quickPreset = presetGrp.addComboBox(
    "Perfil",
    ["Personalizado", "Fila de logos", "Botón", "Tarjeta", "Grilla 3×N", "Barra Nav (Between)"],
    0
  );

  // Disposición
  const layout = leftCol.addGroup("Disposición");
  dlg.direction = layout.addButtonSet("Dirección", ["Horizontal", "Vertical"], p.direction);
  dlg.gapMode = layout.addButtonSet("Espaciado", ["Fijo", "Auto (Between)"], p.gapMode);
  dlg.gap = layout.addUnitValueEditor("Gap", UnitType.Pixel, doc.units, p.gap, -1000 * pt).setNoMaxValue();
  dlg.align = layout.addButtonSet("Alineación", ["Inicio", "Centro", "Fin"], p.align);
  dlg.equalizeMode = layout.addButtonSet("Igualar eje", ["Original", "Proporcional", "Estirar"], p.equalizeMode);
  dlg.orderMode = layout.addButtonSet("Orden", ["Posición", "Panel Capas"], p.orderMode);
  dlg.reverse = layout.addSwitch("Invertir orden", p.reverse);

  if (typeof layout.addSpatialAnchor === 'function' && SpatialAnchor) {
    dlg.anchorControl = layout.addSpatialAnchor("Anclaje", indexToAnchorEnum(p.anchorIndex));
    dlg.anchorIsSpatial = true;
  } else {
    dlg.anchorControl = layout.addButtonSet("Anclaje", ["Sup. Izq.", "Centro"], p.anchorIndex == 4 ? 1 : 0);
    dlg.anchorIsSpatial = false;
  }

  // Wrap / Cuadrícula
  const grid = leftCol.addGroup("Wrap / Cuadrícula");
  dlg.wrapMode = grid.addButtonSet("Modo Wrap", ["No", "Por ítems", "Por tamaño"], p.wrapMode);
  dlg.perLine = grid.addUnitValueEditor("Ítems por línea", UnitType.Number, UnitType.Number, p.perLine, 1, 100).setPrecision(0);
  dlg.maxWrapSize = grid.addUnitValueEditor("Tamaño máx.", UnitType.Pixel, doc.units, p.maxWrapSize, 1).setNoMaxValue();
  dlg.crossGap = grid.addUnitValueEditor("Gap secundario", UnitType.Pixel, doc.units, p.crossGap, -1000 * pt).setNoMaxValue();
  dlg.lineAlign = grid.addButtonSet("Alinear líneas", ["Inicio", "Centro", "Fin"], p.lineAlign);

  // Contenedor (Hug / Fijo + Padding + Estilo)
  const box = rightCol.addGroup(hasExistingContainer ? "Contenedor (Actualizando)" : "Contenedor (Hug / Fijo + Padding)");
  dlg.addContainer = box.addSwitch(hasExistingContainer ? "Actualizar contenedor" : "Crear contenedor", p.addContainer);
  dlg.widthMode = box.addButtonSet("Ancho", ["Hug", "Fijo"], p.widthMode);
  dlg.fixedWidth = box.addUnitValueEditor("Ancho fijo", UnitType.Pixel, doc.units, p.fixedWidth, 1).setNoMaxValue();
  dlg.heightMode = box.addButtonSet("Alto", ["Hug", "Fijo"], p.heightMode);
  dlg.fixedHeight = box.addUnitValueEditor("Alto fijo", UnitType.Pixel, doc.units, p.fixedHeight, 1).setNoMaxValue();

  dlg.padMode = box.addButtonSet("Padding", ["Uniforme", "H / V", "4 Lados"], p.padMode);
  dlg.padTop = box.addUnitValueEditor("Arriba / Uniforme", UnitType.Pixel, doc.units, p.padTop, 0).setNoMaxValue();
  dlg.padRight = box.addUnitValueEditor("Derecha / Horizontal", UnitType.Pixel, doc.units, p.padRight, 0).setNoMaxValue();
  dlg.padBottom = box.addUnitValueEditor("Abajo", UnitType.Pixel, doc.units, p.padBottom, 0).setNoMaxValue();
  dlg.padLeft = box.addUnitValueEditor("Izquierda", UnitType.Pixel, doc.units, p.padLeft, 0).setNoMaxValue();
  dlg.radius = box.addUnitValueEditor("Radio de esquina", UnitType.Pixel, doc.units, p.radius, 0).setNoMaxValue();

  dlg.applyStyleExisting = hasExistingContainer
    ? box.addSwitch("Cambiar estilo / color", false)
    : null;
  dlg.containerStyle = box.addButtonSet("Estilo", ["Borde", "Relleno", "Tarjeta", "Invisible"], p.containerStyle);
  dlg.fillColour = box.addColourPicker("Color relleno", hexToColour(p.fillHex, SVG11.whitesmoke));
  dlg.strokeColour = box.addColourPicker("Color borde", hexToColour(p.strokeHex, SVG11.black));
  dlg.strokeWeight = box.addUnitValueEditor("Grosor borde", UnitType.Pixel, doc.units, p.strokeWeight, 0).setNoMaxValue();

  // Opciones
  const opts = rightCol.addGroup("Opciones");
  dlg.groupFrame = opts.addSwitch("Agrupar en capa Frame", hasExistingFrame);
  dlg.cascadeNested = opts.addSwitch("Recalcular frames anidados", p.cascadeNested);
  dlg.useVisible = opts.addSwitch("Incluir trazos y efectos", p.useVisible);

  if (ignoredAbsCount > 0 && typeof opts.addStaticText === 'function') {
    opts.addStaticText("Excepciones", `${ignoredAbsCount} capa(s) [abs] fijadas`);
  }

  dlg.syncControls = () => {
    const wm = dlg.wrapMode.selectedIndex;
    const isAutoGap = dlg.gapMode.selectedIndex == 1;
    dlg.gap.isEnabled = !isAutoGap;
    dlg.perLine.isEnabled = wm == 1;
    dlg.maxWrapSize.isEnabled = wm == 2;
    dlg.crossGap.isEnabled = wm != 0;

    const hasBox = dlg.addContainer.value;
    const mainIsFixed = hasBox && (dlg.direction.selectedIndex == 0 ? dlg.widthMode.selectedIndex == 1 : dlg.heightMode.selectedIndex == 1);
    dlg.lineAlign.isEnabled = !isAutoGap && (wm != 0 || mainIsFixed);

    const pm = dlg.padMode.selectedIndex;
    const canStyle = hasBox && (!hasExistingContainer || (dlg.applyStyleExisting && dlg.applyStyleExisting.value));
    const st = dlg.containerStyle.selectedIndex;

    dlg.widthMode.isEnabled = hasBox;
    dlg.fixedWidth.isEnabled = hasBox && dlg.widthMode.selectedIndex == 1;
    dlg.heightMode.isEnabled = hasBox;
    dlg.fixedHeight.isEnabled = hasBox && dlg.heightMode.selectedIndex == 1;

    dlg.padMode.isEnabled = hasBox;
    dlg.padTop.isEnabled = hasBox;
    dlg.padRight.isEnabled = hasBox && pm >= 1;
    dlg.padBottom.isEnabled = hasBox && pm == 2;
    dlg.padLeft.isEnabled = hasBox && pm == 2;
    dlg.radius.isEnabled = hasBox;

    if (dlg.applyStyleExisting) dlg.applyStyleExisting.isEnabled = hasBox;
    dlg.containerStyle.isEnabled = canStyle;
    dlg.fillColour.isEnabled = canStyle && (st == 1 || st == 2);
    dlg.strokeColour.isEnabled = canStyle && (st == 0 || st == 2);
    dlg.strokeWeight.isEnabled = canStyle && (st == 0 || st == 2);

    dlg.groupFrame.isEnabled = !hasExistingFrame;
    dlg.cascadeNested.isEnabled = hasNestedFrames;
  };
  dlg.syncControls();

  dlg.initialWidth = 800;
  return dlg;
}

function readOptions(dlg) {
  const pm = dlg.padMode.selectedIndex;
  const pTop = dlg.padTop.value;
  const pRight = pm == 0 ? pTop : dlg.padRight.value;
  const pBottom = pm == 2 ? dlg.padBottom.value : pTop;
  const pLeft = pm == 2 ? dlg.padLeft.value : pRight;

  const anchorIndex = dlg.anchorIsSpatial
    ? anchorEnumToIndex(dlg.anchorControl.value)
    : (dlg.anchorControl.selectedIndex == 1 ? 4 : 0);

  return {
    isHorizontal: dlg.direction.selectedIndex == 0,
    autoGap: dlg.gapMode.selectedIndex == 1,
    gap: dlg.gap.value,
    align: dlg.align.selectedIndex,
    equalizeMode: dlg.equalizeMode.selectedIndex,
    lineAlign: dlg.lineAlign.selectedIndex,
    anchorIndex,
    orderByLayers: dlg.orderMode.selectedIndex == 1,
    reverse: dlg.reverse.value,
    wrapMode: dlg.wrapMode.selectedIndex,
    perLine: Math.max(1, Math.round(dlg.perLine.value)),
    maxWrapSize: Math.max(1, dlg.maxWrapSize.value),
    crossGap: dlg.crossGap.value,
    addContainer: dlg.addContainer.value,
    widthMode: dlg.widthMode.selectedIndex,
    fixedWidth: Math.max(1, dlg.fixedWidth.value),
    heightMode: dlg.heightMode.selectedIndex,
    fixedHeight: Math.max(1, dlg.fixedHeight.value),
    padMode: pm,
    padTop: pTop,
    padRight: pRight,
    padBottom: pBottom,
    padLeft: pLeft,
    radius: dlg.radius.value,
    applyStyleExisting: dlg.applyStyleExisting ? dlg.applyStyleExisting.value : false,
    containerStyle: dlg.containerStyle.selectedIndex,
    fillColour: dlg.fillColour.value,
    strokeColour: dlg.strokeColour.value,
    strokeWeight: Math.max(0, dlg.strokeWeight.value),
    groupFrame: dlg.groupFrame.value,
    cascadeNested: dlg.cascadeNested.value,
    useVisible: dlg.useVisible.value
  };
}

// ---- Flujo principal ----

function main() {
  const doc = Document.current;
  if (!doc) {
    alert("Abre un documento primero.");
    return;
  }

  const originalSelection = doc.selection;
  let allNodes = originalSelection.nodes.toArray();
  if (allNodes.length == 0) {
    alert("Selecciona al menos 1 objeto o un Auto Layout Frame.");
    return;
  }

  let existingFrame = null;
  if (allNodes.length == 1 && isFrameNode(allNodes[0])) {
    existingFrame = allNodes[0];
    allNodes = existingFrame.children.toArray();
  }

  const existingContainer = allNodes.find(n => isContainerNode(n)) || null;
  const nonContainerNodes = existingContainer
    ? allNodes.filter(n => !n.isSameNode(existingContainer))
    : allNodes;

  const absNodes = nonContainerNodes.filter(n => isAbsoluteNode(n));
  const layoutNodes = nonContainerNodes.filter(n => !isAbsoluteNode(n));

  if (layoutNodes.length == 0) {
    alert("Selecciona al menos 1 objeto que no sea contenedor ni [abs].");
    return;
  }

  const savedPreset =
    (existingFrame && parsePreset(getNodeName(existingFrame), doc)) ||
    (existingContainer && parsePreset(getNodeName(existingContainer), doc)) ||
    null;

  const existingContainerBox = existingContainer ? existingContainer.getSpreadBaseBox() : null;
  const bottomNode = findBottomNode(nonContainerNodes);
  const snapshots = captureFrameTree(layoutNodes, doc, existingContainer);
  const hasNestedFrames = snapshots.some(s => s.nested != null);
  const detectedLayout = detectInitialLayout(snapshots, existingContainerBox, doc);

  const dlg = buildDialog(
    doc,
    existingContainer != null,
    existingFrame != null,
    hasNestedFrames,
    absNodes.length,
    savedPreset,
    detectedLayout
  );

  let suppressEvents = false;
  let lastQuickPresetIdx = 0;

  const update = (preview) => {
    dlg.syncControls();
    const opts = readOptions(dlg);
    doc.clearPreviews();
    const cmd = createAutoLayoutCommand(
      doc,
      snapshots,
      existingContainer,
      existingContainerBox,
      originalSelection,
      opts,
      preview
    );
    if (cmd) doc.executeCommand(cmd, preview);
    return opts;
  };

  dlg.onControlValueChangedHandler = () => {
    if (suppressEvents) return;
    const qpIdx = dlg.quickPreset.selectedIndex;
    if (qpIdx !== lastQuickPresetIdx) {
      lastQuickPresetIdx = qpIdx;
      if (qpIdx > 0) {
        suppressEvents = true;
        try { applyQuickPresetToDialog(dlg, qpIdx, doc); } finally { suppressEvents = false; }
      }
    }
    update(true);
  };

  update(true);

  if (isOk(dlg.runModal())) {
    const opts = update(false);
    const tag = `[${encodePreset(opts)}]`;
    const createdContainer = (opts.addContainer && !existingContainer && doc.selection.nodes.count > 0)
      ? doc.selection.nodes.toArray()[0]
      : null;

    if (existingContainer || existingFrame) {
      const renameBuilder = CompoundCommandBuilder.create();
      if (existingContainer) setNodeNameCommandOrDirect(doc, existingContainer, `${CONTAINER_NAME} ${tag}`, renameBuilder);
      if (existingFrame) setNodeNameCommandOrDirect(doc, existingFrame, `${FRAME_NAME} ${tag}`, renameBuilder);
      try { doc.executeCommand(renameBuilder.createCommand()); } catch (_) {}
    }

    if (opts.groupFrame && !existingFrame) {
      const frameBuilder = AddChildNodesCommandBuilder.create();
      const targetParent = layoutNodes[0]?.parent;
      if (targetParent && typeof frameBuilder.setInsertionTarget === 'function') {
        try { frameBuilder.setInsertionTarget(targetParent); } catch (_) {}
      }
      frameBuilder.addNode(ContainerNodeDefinition.create(`${FRAME_NAME} ${tag}`));
      doc.executeCommand(frameBuilder.createCommand(true));

      const frameNode = doc.selection.nodes.toArray()[0];
      if (frameNode) {
        const pack = CompoundCommandBuilder.create();
        const containerNode = createdContainer || existingContainer;
        if (containerNode) {
          pack.addCommand(DocumentCommand.createMoveNodes(
            Selection.create(doc, containerNode), frameNode, NodeMoveType.Inside
          ));
        }
        for (const n of layoutNodes) {
          pack.addCommand(DocumentCommand.createMoveNodes(
            Selection.create(doc, n), frameNode, NodeMoveType.Inside
          ));
        }
        for (const n of absNodes) {
          pack.addCommand(DocumentCommand.createMoveNodes(
            Selection.create(doc, n), frameNode, NodeMoveType.Inside
          ));
        }
        pack.addCommand(DocumentCommand.createSetSelection(Selection.create(doc, frameNode)));
        doc.executeCommand(pack.createCommand());
      }
    } else if (createdContainer) {
      const reorder = CompoundCommandBuilder.create()
        .addCommand(DocumentCommand.createMoveNodes(
          Selection.create(doc, createdContainer), bottomNode, NodeMoveType.Before
        ))
        .addCommand(DocumentCommand.createSetSelection(originalSelection))
        .createCommand();
      doc.executeCommand(reorder);
    }
  }

  doc.clearPreviews();
}

main();
