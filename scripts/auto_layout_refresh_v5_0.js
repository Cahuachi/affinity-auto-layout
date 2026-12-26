'use strict';

// Auto Layout Refresh v5.0 (1 clic, sin diálogo) para Affinity Studio
// Selecciona uno o varios Auto Layout Frames (o cualquier objeto DENTRO de un Frame,
// o un Auto Layout Container + sus ítems) y ejecuta este script con 1 clic:
// - Lee los presets [...] guardados en cada capa.
// - Recalcula primero los Auto Layout Frames anidados (de adentro hacia afuera).
// - Respeta capas con [abs] en el nombre (Ignore Auto Layout).
// - Aplica todo en un solo paso deshacible (Ctrl+Z).

const { CompoundCommandBuilder, DocumentCommand } = require('/commands.js');
const { Document } = require('/document.js');
const { CurveBuilder, PolyCurve, Transform } = require('/geometry.js');
const { Selection } = require('/selections.js');

const CONTAINER_NAME = "Auto Layout Container";
const FRAME_NAME = "Auto Layout Frame";

const ANCHOR_COORDS = [
  [0.0, 0.0], [0.5, 0.0], [1.0, 0.0],
  [0.0, 0.5], [0.5, 0.5], [1.0, 0.5],
  [0.0, 1.0], [0.5, 1.0], [1.0, 1.0]
];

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

function findEnclosingFrame(node) {
  let cur = node;
  while (cur) {
    if (isFrameNode(cur)) return cur;
    cur = cur.parent;
  }
  return null;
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
  const wrapMode = data.wm !== undefined ? num('wm', 0) : (data.w === '1' ? 1 : 0);

  const pm = num('pm', 0);
  const pTop = pads[0] ?? 24;
  const pRight = pm == 0 ? pTop : (pads[1] ?? pTop);
  const pBottom = pm == 2 ? (pads[2] ?? pTop) : pTop;
  const pLeft = pm == 2 ? (pads[3] ?? pRight) : pRight;

  return {
    isHorizontal: num('d', 0) == 0,
    autoGap: num('gm', 0) == 1,
    gap: num('g', 16),
    align: num('a', 1),
    equalizeMode: num('eq', 0),
    lineAlign: num('la', 0),
    anchorIndex: num('an', 0),
    orderByLayers: num('om', 0) == 1,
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
    padTop: pTop,
    padRight: pRight,
    padBottom: pBottom,
    padLeft: pLeft,
    radius: num('r', 0),
    cascadeNested: data.nc !== '0',
    useVisible: data.v === '1'
  };
}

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

function captureFrameTree(nodes, doc) {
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
      const childOpts =
        parsePreset(getNodeName(node), doc) ||
        (childContainer && parsePreset(getNodeName(childContainer), doc)) ||
        null;

      if (childFlowNodes.length > 0 && childOpts) {
        entry.nested = {
          existingContainer: childContainer,
          existingContainerBox: childContainer ? childContainer.getSpreadBaseBox() : null,
          snapshots: captureFrameTree(childFlowNodes, doc),
          opts: childOpts
        };
      }
    }
    return entry;
  });
}

function solveLayoutPlan(snapshots, existingContainer, existingContainerBox, opts) {
  const nestedPlans = [];

  const items = snapshots.map(s => {
    let box = opts.useVisible ? s.visible : s.base;
    if (opts.cascadeNested && s.nested) {
      const subPlan = solveLayoutPlan(
        s.nested.snapshots,
        s.nested.existingContainer,
        s.nested.existingContainerBox,
        s.nested.opts
      );
      nestedPlans.push(subPlan);
      box = subPlan.resultBounds;
    }
    return { node: s.node, layerIndex: s.layerIndex, box };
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

  const fixedInnerMain = mainFixed
    ? Math.max(1, (opts.isHorizontal ? opts.fixedWidth : opts.fixedHeight) - mainPadStart - mainPadEnd)
    : null;
  const fixedInnerCross = crossFixed
    ? Math.max(1, (opts.isHorizontal ? opts.fixedHeight : opts.fixedWidth) - crossPadStart - crossPadEnd)
    : null;

  const rawMaxCross = Math.max(1, ...items.map(i => opts.isHorizontal ? i.box.height : i.box.width));
  const targetCross = (crossFixed && opts.wrapMode == 0 && fixedInnerCross !== null) ? fixedInnerCross : rawMaxCross;

  const sizedItems = items.map(item => {
    const b = item.box;
    let sx = 1, sy = 1, newW = b.width, newH = b.height;
    if (opts.equalizeMode == 1 && b.width > 1e-4 && b.height > 1e-4) {
      const ratio = opts.isHorizontal ? (targetCross / b.height) : (targetCross / b.width);
      sx = ratio; sy = ratio; newW = b.width * ratio; newH = b.height * ratio;
    } else if (opts.equalizeMode == 2 && b.width > 1e-4 && b.height > 1e-4) {
      if (opts.isHorizontal) { sy = targetCross / b.height; newH = targetCross; }
      else { sx = targetCross / b.width; newW = targetCross; }
    }
    return { node: item.node, box: b, sx, sy, newW, newH };
  });

  const lines = [];
  if (opts.wrapMode == 1) {
    const chunk = Math.max(1, opts.perLine);
    for (let i = 0; i < sizedItems.length; i += chunk) lines.push(sizedItems.slice(i, i + chunk));
  } else if (opts.wrapMode == 2) {
    const maxLimit = Math.max(1, opts.maxWrapSize);
    let currentLine = [], currentMain = 0;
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

  let totalMainSpan = opts.isHorizontal ? origItemsBounds.width : origItemsBounds.height;
  if (mainFixed && fixedInnerMain !== null) totalMainSpan = fixedInnerMain;
  else if (existingContainerBox) {
    const innerSpan = opts.isHorizontal
      ? (existingContainerBox.width - opts.padLeft - opts.padRight)
      : (existingContainerBox.height - opts.padTop - opts.padBottom);
    if (innerSpan > 0) totalMainSpan = innerSpan;
  } else if (opts.wrapMode == 2) {
    totalMainSpan = Math.max(totalMainSpan, opts.maxWrapSize);
  }

  const lineMetrics = lines.map(line => {
    const thickness = Math.max(...line.map(i => opts.isHorizontal ? i.newH : i.newW));
    const sumMain = line.reduce((acc, i) => acc + (opts.isHorizontal ? i.newW : i.newH), 0);
    let lineGap = opts.gap;
    if (opts.autoGap && line.length > 1) {
      lineGap = Math.max(0, (totalMainSpan - sumMain) / (line.length - 1));
    }
    const lineMainLength = sumMain + Math.max(0, line.length - 1) * lineGap;
    return { line, thickness, lineGap, lineMainLength };
  });

  const naturalMaxMain = Math.max(...lineMetrics.map(m => m.lineMainLength));
  const referenceMainSpan = (mainFixed && fixedInnerMain !== null) ? Math.max(fixedInnerMain, naturalMaxMain) : naturalMaxMain;

  const placements = [];
  let crossCursor = opts.isHorizontal ? startY : startX;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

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

  const contentBox = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  let containerRect = null;

  if (opts.addContainer && existingContainer && minX < Infinity) {
    let rx = minX - opts.padLeft;
    let ry = minY - opts.padTop;
    let rw = contentBox.width + opts.padLeft + opts.padRight;
    let rh = contentBox.height + opts.padTop + opts.padBottom;

    if (opts.widthMode == 1) {
      const targetW = Math.max(1, opts.fixedWidth);
      const innerW = targetW - opts.padLeft - opts.padRight;
      if (opts.isHorizontal) rx = startX - opts.padLeft;
      else {
        const extra = innerW - contentBox.width;
        if (opts.align == 1) rx = minX - opts.padLeft - extra / 2;
        else if (opts.align == 2) rx = minX - opts.padLeft - extra;
      }
      rw = targetW;
    }

    if (opts.heightMode == 1) {
      const targetH = Math.max(1, opts.fixedHeight);
      const innerH = targetH - opts.padTop - opts.padBottom;
      if (!opts.isHorizontal) ry = startY - opts.padTop;
      else {
        const extra = innerH - contentBox.height;
        if (opts.align == 1) ry = minY - opts.padTop - extra / 2;
        else if (opts.align == 2) ry = minY - opts.padTop - extra;
      }
      rh = targetH;
    }

    containerRect = { x: rx, y: ry, width: rw, height: rh };
  }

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

  return {
    nestedPlans,
    placements: finalPlacements,
    containerRect,
    existingContainer,
    opts,
    resultBounds: containerRect || {
      x: contentBox.x + shiftX,
      y: contentBox.y + shiftY,
      width: contentBox.width,
      height: contentBox.height
    }
  };
}

function emitPlanCommands(doc, plan, builder) {
  let hasActions = false;
  for (const sub of plan.nestedPlans) {
    if (emitPlanCommands(doc, sub, builder)) hasActions = true;
  }

  for (const p of plan.placements) {
    const sel = Selection.create(doc, p.node);
    const hasScale = Math.abs(p.sx - 1) > 1e-4 || Math.abs(p.sy - 1) > 1e-4;
    if (hasScale && typeof Transform.createScale === 'function') {
      builder.addCommand(DocumentCommand.createTransform(sel, Transform.createTranslate(-p.bx, -p.by), { mergeable: false }));
      builder.addCommand(DocumentCommand.createTransform(sel, Transform.createScale(p.sx, p.sy), { mergeable: false }));
      builder.addCommand(DocumentCommand.createTransform(sel, Transform.createTranslate(p.targetX, p.targetY), { mergeable: false }));
      hasActions = true;
    } else {
      const dx = p.targetX - p.bx;
      const dy = p.targetY - p.by;
      if (Math.abs(dx) > 1e-4 || Math.abs(dy) > 1e-4) {
        builder.addCommand(DocumentCommand.createTransform(sel, Transform.createTranslate(dx, dy), { mergeable: false }));
        hasActions = true;
      }
    }
  }

  if (plan.containerRect && plan.existingContainer) {
    const rc = plan.containerRect;
    const poly = PolyCurve.create();
    poly.addCurve(createRoundedRectCurve(rc.x, rc.y, rc.width, rc.height, plan.opts.radius));
    builder.addCommand(DocumentCommand.createSetCurves(plan.existingContainer.curvesInterface, poly));
    hasActions = true;
  }

  return hasActions;
}

function main() {
  const doc = Document.current;
  if (!doc) {
    alert("Abre un documento primero.");
    return;
  }

  const originalSelection = doc.selection;
  const selected = originalSelection.nodes.toArray();
  if (selected.length == 0) {
    alert("Selecciona un Auto Layout Frame, un objeto dentro de él, o un Auto Layout Container + ítems.");
    return;
  }

  const builder = CompoundCommandBuilder.create();
  let totalActions = false;

  // Caso A: Hay uno o más Auto Layout Frames seleccionados (o nodos dentro de un Frame)
  const targetFrames = [];
  for (const n of selected) {
    const f = findEnclosingFrame(n);
    if (f && !targetFrames.some(existing => existing.isSameNode(f))) {
      targetFrames.push(f);
    }
  }

  if (targetFrames.length > 0) {
    // Evitar procesar un hijo si su ancestro ya está en la lista (el ancestro lo recalcula en cascada)
    const rootFrames = targetFrames.filter(f => {
      let p = f.parent;
      while (p) {
        if (targetFrames.some(other => other.isSameNode(p))) return false;
        p = p.parent;
      }
      return true;
    });

    for (const frame of rootFrames) {
      const children = frame.children.toArray();
      const container = children.find(c => isContainerNode(c)) || null;
      const flowNodes = children.filter(c => (!container || !c.isSameNode(container)) && !isAbsoluteNode(c));
      const opts =
        parsePreset(getNodeName(frame), doc) ||
        (container && parsePreset(getNodeName(container), doc)) ||
        null;

      if (!opts || flowNodes.length == 0) continue;
      const snapshots = captureFrameTree(flowNodes, doc);
      const containerBox = container ? container.getSpreadBaseBox() : null;
      const plan = solveLayoutPlan(snapshots, container, containerBox, opts);
      if (emitPlanCommands(doc, plan, builder)) totalActions = true;
    }
  } else {
    // Caso B: Selección manual que incluye un Auto Layout Container
    const container = selected.find(n => isContainerNode(n)) || null;
    if (!container) {
      alert("No se encontró ningún Auto Layout Frame ni Auto Layout Container con preset guardado.");
      return;
    }
    const opts = parsePreset(getNodeName(container), doc);
    const flowNodes = selected.filter(n => !n.isSameNode(container) && !isAbsoluteNode(n));
    if (!opts || flowNodes.length == 0) {
      alert("El contenedor no tiene un preset [...] guardado o no hay ítems seleccionados.");
      return;
    }
    const snapshots = captureFrameTree(flowNodes, doc);
    const plan = solveLayoutPlan(snapshots, container, container.getSpreadBaseBox(), opts);
    if (emitPlanCommands(doc, plan, builder)) totalActions = true;
  }

  if (!totalActions) return;

  builder.addCommand(DocumentCommand.createSetSelection(originalSelection));
  doc.executeCommand(builder.createCommand());
}

main();
