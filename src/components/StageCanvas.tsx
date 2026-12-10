import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  Grid,
  Maximize,
  Crop,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  FlaElement,
  FlaProject,
  FlaShapeElement,
  FlaTimeline,
  Matrix2D,
  Point2D,
  RenderQuality,
  StudioTool,
} from '../types/fla';
import {
  createOvalShape,
  createRectShape,
  createStrokePolylineShape,
  createTextElementAt,
  getElementLocalBounds,
  getElementWorldBounds,
  hitTestTimeline,
  renderProjectFrame,
} from '../utils/canvasRenderer';
import { composeMatrix, decomposeMatrix, transformPoint } from '../utils/matrixMath';
import { evaluateLayerAtFrame } from '../utils/timelineEngine';

interface StageCanvasProps {
  project: FlaProject;
  activeTimeline: FlaTimeline;
  editBreadcrumb: string[]; // e.g. ['Scene 1'] or ['Scene 1', 'BouncyCharacter']
  onExitToBreadcrumbIndex: (index: number) => void;
  onEnterSymbol: (symbolName: string) => void;
  currentFrame: number;
  activeLayerId: string;
  activeTool: StudioTool;
  fillColor: string;
  strokeColor: string;
  strokeWeight: number;
  onionSkin: boolean;
  isPlaying?: boolean;
  selectedElementId: string | null;
  onSelectElement: (elementId: string | null, layerId?: string) => void;
  onCommitElement: (element: FlaElement) => void;
  onUpdateElement: (elementId: string, updater: (el: FlaElement) => FlaElement, recordHistory?: boolean) => void;
  onDeleteElement: (elementId: string) => void;
  onSampleColor: (fill?: string, stroke?: string) => void;
  onTemporaryToolSwitch?: (tool: StudioTool) => void;
  renderQuality: RenderQuality;
  onChangeRenderQuality: (q: RenderQuality) => void;
}

type DragMode =
  | { kind: 'none' }
  | { kind: 'pan'; startX: number; startY: number; origPanX: number; origPanY: number }
  | { kind: 'move'; elementId: string; startStage: Point2D; origMatrix: Matrix2D }
  | {
      kind: 'scale';
      elementId: string;
      handle: string;
      startStage: Point2D;
      origMatrix: Matrix2D;
      localBounds: { x: number; y: number; width: number; height: number };
    }
  | {
      kind: 'rotate';
      elementId: string;
      pivotStage: Point2D;
      startAngle: number;
      origMatrix: Matrix2D;
    }
  | { kind: 'draw_brush'; points: Point2D[] }
  | { kind: 'draw_shape'; shapeTool: 'line' | 'rect' | 'oval'; start: Point2D; current: Point2D };

export const StageCanvas: React.FC<StageCanvasProps> = ({
  project,
  activeTimeline,
  editBreadcrumb,
  onExitToBreadcrumbIndex,
  onEnterSymbol,
  currentFrame,
  activeLayerId,
  activeTool,
  fillColor,
  strokeColor,
  strokeWeight,
  onionSkin,
  isPlaying = false,
  selectedElementId,
  onSelectElement,
  onCommitElement,
  onUpdateElement,
  onDeleteElement,
  onSampleColor,
  renderQuality,
  onChangeRenderQuality,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [viewport, setViewport] = useState({ width: 900, height: 540 });
  const [zoom, setZoom] = useState(0.75);
  const [pan, setPan] = useState({ x: 80, y: 40 });
  const [showGrid, setShowGrid] = useState(false);
  const [clipToStage, setClipToStage] = useState(true);
  const [spacePressed, setSpacePressed] = useState(false);
  const [dragState, setDragState] = useState<DragMode>({ kind: 'none' });
  const [editingText, setEditingText] = useState<{
    id: string;
    value: string;
    screenX: number;
    screenY: number;
  } | null>(null);
  const [renderTick, setRenderTick] = useState(0);

  const fitStageToView = useCallback(() => {
    const pad = 64;
    const availW = Math.max(200, viewport.width - pad);
    const availH = Math.max(200, viewport.height - pad);
    const nextZoom = Math.min(availW / project.width, availH / project.height, 1.5);
    const clampedZoom = Math.max(0.15, Math.round(nextZoom * 100) / 100);
    setZoom(clampedZoom);
    setPan({
      x: (viewport.width - project.width * clampedZoom) / 2,
      y: (viewport.height - project.height * clampedZoom) / 2,
    });
  }, [viewport.width, viewport.height, project.width, project.height]);

  // Fit on initial mount or project dimension change
  useEffect(() => {
    fitStageToView();
  }, [project.id, project.width, project.height]);

  // Observe container size
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setViewport({
          width: Math.max(200, entry.contentRect.width),
          height: Math.max(200, entry.contentRect.height),
        });
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // Spacebar temporary hand panning
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) {
        setSpacePressed(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePressed(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  const screenToStage = useCallback(
    (clientX: number, clientY: number): Point2D => {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left - pan.x) / zoom,
        y: (clientY - rect.top - pan.y) / zoom,
      };
    },
    [pan.x, pan.y, zoom]
  );

  const findSelectedElement = useCallback((): { layerId: string; element: FlaElement } | null => {
    if (!selectedElementId) return null;
    for (const layer of activeTimeline.layers) {
      const ev = evaluateLayerAtFrame(layer, currentFrame);
      const hit = ev.elements.find((e) => e.id === selectedElementId);
      if (hit) return { layerId: layer.id, element: hit };
    }
    return null;
  }, [activeTimeline, currentFrame, selectedElementId]);

  // Sync backing store dimensions only when viewport changes (never reallocate during playback)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.max(1, Math.round(viewport.width * dpr));
    const targetH = Math.max(1, Math.round(viewport.height * dpr));
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;
  }, [viewport.width, viewport.height]);

  // Main Canvas Render Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.max(1, Math.round(viewport.width * dpr));
    const targetH = Math.max(1, Math.round(viewport.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.save();
    ctx.scale(dpr, dpr);

    // Pasteboard background
    ctx.fillStyle = '#23252A';
    ctx.fillRect(0, 0, viewport.width, viewport.height);

    // Transform into Stage Space
    ctx.save();
    ctx.translate(pan.x, pan.y);
    ctx.scale(zoom, zoom);

    // Drop shadow behind stage frame
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(6 / zoom, 8 / zoom, project.width, project.height);

    // Clip to stage if enabled
    if (clipToStage) {
      ctx.beginPath();
      ctx.rect(0, 0, project.width, project.height);
      ctx.clip();
    }

    // Render Timeline Frame
    renderProjectFrame(ctx, project, activeTimeline, currentFrame, {
      showBackground: true,
      showGuides: true,
      onionSkin: onionSkin ? { enabled: true, prev: 2, next: 1 } : undefined,
      onAssetLoad: () => setRenderTick((t) => t + 1),
      quality: renderQuality,
    });

    // Optional Grid Overlay
    if (showGrid) {
      ctx.save();
      ctx.strokeStyle = 'rgba(100, 116, 139, 0.25)';
      ctx.lineWidth = 1 / zoom;
      const step = 40;
      for (let gx = step; gx < project.width; gx += step) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, project.height);
        ctx.stroke();
      }
      for (let gy = step; gy < project.height; gy += step) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(project.width, gy);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Preview active drawing stroke / shape
    if (dragState.kind === 'draw_brush' && dragState.points.length > 1) {
      const preview = createStrokePolylineShape(dragState.points, strokeColor === 'none' ? '#000000' : strokeColor, strokeWeight);
      ctx.save();
      ctx.transform(preview.matrix.a, preview.matrix.b, preview.matrix.c, preview.matrix.d, preview.matrix.tx, preview.matrix.ty);
      ctx.strokeStyle = strokeColor === 'none' ? '#000000' : strokeColor;
      ctx.lineWidth = strokeWeight;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const seg of preview.strokePaths[0].subpaths[0]) {
        if (seg.type === 'M') ctx.moveTo(seg.x, seg.y);
        else if (seg.type === 'L') ctx.lineTo(seg.x, seg.y);
        else if (seg.type === 'Q') ctx.quadraticCurveTo(seg.cx, seg.cy, seg.x, seg.y);
      }
      ctx.stroke();
      ctx.restore();
    } else if (dragState.kind === 'draw_shape') {
      const { start, current, shapeTool } = dragState;
      ctx.save();
      if (shapeTool === 'line') {
        ctx.strokeStyle = strokeColor === 'none' ? '#000000' : strokeColor;
        ctx.lineWidth = strokeWeight;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        ctx.lineTo(current.x, current.y);
        ctx.stroke();
      } else {
        const rx = Math.min(start.x, current.x);
        const ry = Math.min(start.y, current.y);
        const rw = Math.abs(current.x - start.x);
        const rh = Math.abs(current.y - start.y);
        ctx.beginPath();
        if (shapeTool === 'rect') {
          ctx.rect(rx, ry, rw, rh);
        } else {
          ctx.ellipse(rx + rw / 2, ry + rh / 2, rw / 2, rh / 2, 0, 0, Math.PI * 2);
        }
        if (fillColor !== 'none') {
          ctx.fillStyle = fillColor;
          ctx.fill();
        }
        if (strokeColor !== 'none' && strokeWeight > 0) {
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = strokeWeight;
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    ctx.restore(); // end stage space clip

    // Stage border outline (unclipped)
    ctx.save();
    ctx.translate(pan.x, pan.y);
    ctx.scale(zoom, zoom);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1 / zoom;
    ctx.strokeRect(0, 0, project.width, project.height);

    // Selection Bounding Box & Handles (hidden during playback for clean preview)
    const sel = !isPlaying ? findSelectedElement() : null;
    if (sel && (activeTool === 'select' || activeTool === 'transform')) {
      const b = getElementWorldBounds(sel.element, project.library);
      const px = 1 / zoom;

      ctx.strokeStyle = '#3B82F6';
      ctx.lineWidth = 1.5 * px;
      ctx.strokeRect(b.x, b.y, b.width, b.height);

      // Rotation handle stem + circle
      const rotX = b.x + b.width / 2;
      const rotY = b.y - 22 * px;
      ctx.beginPath();
      ctx.moveTo(rotX, b.y);
      ctx.lineTo(rotX, rotY);
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(rotX, rotY, 4.5 * px, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // 8 corner/side handles
      const handles = [
        { x: b.x, y: b.y },
        { x: b.x + b.width / 2, y: b.y },
        { x: b.x + b.width, y: b.y },
        { x: b.x + b.width, y: b.y + b.height / 2 },
        { x: b.x + b.width, y: b.y + b.height },
        { x: b.x + b.width / 2, y: b.y + b.height },
        { x: b.x, y: b.y + b.height },
        { x: b.x, y: b.y + b.height / 2 },
      ];
      const hs = 7 * px;
      for (const h of handles) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
        ctx.strokeRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
      }

      // Transformation Pivot Point
      const pivotWorld = transformPoint(sel.element.matrix, sel.element.transformationPoint);
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = '#1D4ED8';
      ctx.beginPath();
      ctx.arc(pivotWorld.x, pivotWorld.y, 4 * px, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();
    ctx.restore();
  }, [
    viewport,
    pan,
    zoom,
    project,
    activeTimeline,
    currentFrame,
    clipToStage,
    onionSkin,
    showGrid,
    dragState,
    fillColor,
    strokeColor,
    strokeWeight,
    activeTool,
    isPlaying,
    renderTick,
    renderQuality,
    findSelectedElement,
  ]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const stagePt = screenToStage(e.clientX, e.clientY);

    // Middle mouse or Hand tool or Space+Drag -> Pan
    if (e.button === 1 || activeTool === 'hand' || spacePressed) {
      setDragState({
        kind: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        origPanX: pan.x,
        origPanY: pan.y,
      });
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (activeTool === 'zoom') {
      const factor = e.altKey ? 0.8 : 1.25;
      const nextZ = Math.max(0.15, Math.min(6, zoom * factor));
      const rect = e.currentTarget.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      setPan({
        x: sx - ((sx - pan.x) / zoom) * nextZ,
        y: sy - ((sy - pan.y) / zoom) * nextZ,
      });
      setZoom(nextZ);
      return;
    }

    if (activeTool === 'select' || activeTool === 'transform') {
      // Check selection handles first
      const sel = findSelectedElement();
      if (sel) {
        const b = getElementWorldBounds(sel.element, project.library);
        const tol = 10 / zoom;
        const rotHandle = { x: b.x + b.width / 2, y: b.y - 22 / zoom };
        if (Math.hypot(stagePt.x - rotHandle.x, stagePt.y - rotHandle.y) <= tol) {
          const pivotStage = transformPoint(sel.element.matrix, sel.element.transformationPoint);
          setDragState({
            kind: 'rotate',
            elementId: sel.element.id,
            pivotStage,
            startAngle: Math.atan2(stagePt.y - pivotStage.y, stagePt.x - pivotStage.x),
            origMatrix: { ...sel.element.matrix },
          });
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }

        const handleMap: Array<{ id: string; x: number; y: number }> = [
          { id: 'nw', x: b.x, y: b.y },
          { id: 'n', x: b.x + b.width / 2, y: b.y },
          { id: 'ne', x: b.x + b.width, y: b.y },
          { id: 'e', x: b.x + b.width, y: b.y + b.height / 2 },
          { id: 'se', x: b.x + b.width, y: b.y + b.height },
          { id: 's', x: b.x + b.width / 2, y: b.y + b.height },
          { id: 'sw', x: b.x, y: b.y + b.height },
          { id: 'w', x: b.x, y: b.y + b.height / 2 },
        ];
        const hitHandle = handleMap.find(
          (h) => Math.hypot(stagePt.x - h.x, stagePt.y - h.y) <= tol
        );
        if (hitHandle) {
          setDragState({
            kind: 'scale',
            elementId: sel.element.id,
            handle: hitHandle.id,
            startStage: stagePt,
            origMatrix: { ...sel.element.matrix },
            localBounds: getElementLocalBounds(sel.element, project.library),
          });
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }
      }

      // Hit test elements on stage
      const hit = hitTestTimeline(activeTimeline, currentFrame, stagePt, project.library);
      if (hit) {
        onSelectElement(hit.element.id, hit.layerId);
        setDragState({
          kind: 'move',
          elementId: hit.element.id,
          startStage: stagePt,
          origMatrix: { ...hit.element.matrix },
        });
        e.currentTarget.setPointerCapture(e.pointerId);
      } else {
        onSelectElement(null);
      }
      return;
    }

    if (activeTool === 'brush') {
      setDragState({ kind: 'draw_brush', points: [stagePt] });
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (activeTool === 'line' || activeTool === 'rect' || activeTool === 'oval') {
      setDragState({
        kind: 'draw_shape',
        shapeTool: activeTool,
        start: stagePt,
        current: stagePt,
      });
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (activeTool === 'text') {
      const txt = createTextElementAt(
        stagePt.x,
        stagePt.y,
        'New Text',
        fillColor === 'none' ? '#000000' : fillColor,
        32
      );
      onCommitElement(txt);
      onSelectElement(txt.id, activeLayerId);
      return;
    }

    if (activeTool === 'bucket') {
      const hit = hitTestTimeline(activeTimeline, currentFrame, stagePt, project.library);
      if (hit && hit.element.kind === 'shape') {
        const nextColor = fillColor === 'none' ? '#3B82F6' : fillColor;
        onUpdateElement(
          hit.element.id,
          (el) => {
            if (el.kind !== 'shape') return el;
            const nextFills =
              el.fills.length > 0
                ? el.fills.map((f) => (f.type === 'solid' ? { ...f, color: nextColor, alpha: 1 } : f))
                : [{ index: 1, type: 'solid' as const, color: nextColor, alpha: 1 }];
            const nextFillPaths =
              el.fillPaths.length > 0
                ? el.fillPaths
                : el.strokePaths.length > 0
                ? [{ fillStyleIndex: 1, subpaths: el.strokePaths[0].subpaths }]
                : [];
            return { ...el, fills: nextFills, fillPaths: nextFillPaths };
          },
          true
        );
      }
      return;
    }

    if (activeTool === 'eyedropper') {
      const hit = hitTestTimeline(activeTimeline, currentFrame, stagePt, project.library);
      if (hit) {
        if (hit.element.kind === 'shape') {
          const f = hit.element.fills.find((x) => x.type === 'solid');
          const s = hit.element.strokes[0];
          onSampleColor(f?.type === 'solid' ? f.color : undefined, s?.color);
        } else if (hit.element.kind === 'text') {
          onSampleColor(hit.element.color, undefined);
        }
      }
      return;
    }

    if (activeTool === 'eraser') {
      const hit = hitTestTimeline(activeTimeline, currentFrame, stagePt, project.library);
      if (hit) {
        onDeleteElement(hit.element.id);
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragState.kind === 'none') return;

    if (dragState.kind === 'pan') {
      setPan({
        x: dragState.origPanX + (e.clientX - dragState.startX),
        y: dragState.origPanY + (e.clientY - dragState.startY),
      });
      return;
    }

    const stagePt = screenToStage(e.clientX, e.clientY);

    if (dragState.kind === 'move') {
      const dx = stagePt.x - dragState.startStage.x;
      const dy = stagePt.y - dragState.startStage.y;
      onUpdateElement(
        dragState.elementId,
        (el) => ({
          ...el,
          matrix: {
            ...dragState.origMatrix,
            tx: dragState.origMatrix.tx + dx,
            ty: dragState.origMatrix.ty + dy,
          },
        }),
        false
      );
      return;
    }

    if (dragState.kind === 'rotate') {
      const curAngle = Math.atan2(
        stagePt.y - dragState.pivotStage.y,
        stagePt.x - dragState.pivotStage.x
      );
      const deltaDeg = ((curAngle - dragState.startAngle) * 180) / Math.PI;
      const d = decomposeMatrix(dragState.origMatrix);
      onUpdateElement(
        dragState.elementId,
        (el) => {
          const linear = composeMatrix(
            0,
            0,
            d.scaleX,
            d.scaleY,
            d.rotationDeg + deltaDeg,
            d.skewXDeg
          );
          const p = el.transformationPoint;
          return {
            ...el,
            matrix: {
              ...linear,
              tx: dragState.pivotStage.x - (linear.a * p.x + linear.c * p.y),
              ty: dragState.pivotStage.y - (linear.b * p.x + linear.d * p.y),
            },
          };
        },
        false
      );
      return;
    }

    if (dragState.kind === 'scale') {
      const dx = stagePt.x - dragState.startStage.x;
      const dy = stagePt.y - dragState.startStage.y;
      const d = decomposeMatrix(dragState.origMatrix);
      const baseW = Math.max(20, dragState.localBounds.width * Math.abs(d.scaleX));
      const baseH = Math.max(20, dragState.localBounds.height * Math.abs(d.scaleY));

      let sxFactor = 1;
      let syFactor = 1;
      if (dragState.handle.includes('e')) sxFactor = Math.max(0.1, (baseW + dx) / baseW);
      if (dragState.handle.includes('w')) sxFactor = Math.max(0.1, (baseW - dx) / baseW);
      if (dragState.handle.includes('s')) syFactor = Math.max(0.1, (baseH + dy) / baseH);
      if (dragState.handle.includes('n')) syFactor = Math.max(0.1, (baseH - dy) / baseH);

      if (e.shiftKey && dragState.handle.length === 2) {
        const uniform = Math.max(sxFactor, syFactor);
        sxFactor = uniform;
        syFactor = uniform;
      }

      onUpdateElement(
        dragState.elementId,
        (el) => ({
          ...el,
          matrix: composeMatrix(
            dragState.origMatrix.tx,
            dragState.origMatrix.ty,
            d.scaleX * sxFactor,
            d.scaleY * syFactor,
            d.rotationDeg,
            d.skewXDeg
          ),
        }),
        false
      );
      return;
    }

    if (dragState.kind === 'draw_brush') {
      const last = dragState.points[dragState.points.length - 1];
      if (Math.hypot(stagePt.x - last.x, stagePt.y - last.y) >= 3) {
        setDragState({ kind: 'draw_brush', points: [...dragState.points, stagePt] });
      }
      return;
    }

    if (dragState.kind === 'draw_shape') {
      setDragState({ ...dragState, current: stagePt });
    }
  };

  const handlePointerUp = () => {
    if (dragState.kind === 'move' || dragState.kind === 'scale' || dragState.kind === 'rotate') {
      // Snapshot for undo history
      onUpdateElement(dragState.elementId, (el) => ({ ...el }), true);
    } else if (dragState.kind === 'draw_brush') {
      if (dragState.points.length >= 2) {
        const shape = createStrokePolylineShape(
          dragState.points,
          strokeColor === 'none' ? '#000000' : strokeColor,
          strokeWeight
        );
        onCommitElement(shape);
      }
    } else if (dragState.kind === 'draw_shape') {
      const { start, current, shapeTool } = dragState;
      const dist = Math.hypot(current.x - start.x, current.y - start.y);
      if (dist >= 4) {
        let shape: FlaShapeElement;
        if (shapeTool === 'line') {
          shape = createStrokePolylineShape(
            [start, current],
            strokeColor === 'none' ? '#000000' : strokeColor,
            strokeWeight
          );
        } else if (shapeTool === 'rect') {
          shape = createRectShape(
            start.x,
            start.y,
            current.x - start.x,
            current.y - start.y,
            fillColor,
            strokeColor,
            strokeWeight
          );
        } else {
          shape = createOvalShape(
            start.x,
            start.y,
            current.x - start.x,
            current.y - start.y,
            fillColor,
            strokeColor,
            strokeWeight
          );
        }
        onCommitElement(shape);
        onSelectElement(shape.id, activeLayerId);
      }
    }
    setDragState({ kind: 'none' });
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (activeTool !== 'select' && activeTool !== 'transform') return;
    const stagePt = screenToStage(e.clientX, e.clientY);
    const hit = hitTestTimeline(activeTimeline, currentFrame, stagePt, project.library);
    if (!hit) return;

    if (hit.element.kind === 'symbol') {
      onEnterSymbol(hit.element.libraryItemName);
    } else if (hit.element.kind === 'text') {
      const rect = e.currentTarget.getBoundingClientRect();
      setEditingText({
        id: hit.element.id,
        value: hit.element.text,
        screenX: e.clientX - rect.left,
        screenY: e.clientY - rect.top,
      });
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      const nextZ = Math.max(0.15, Math.min(6, zoom * factor));
      const rect = e.currentTarget.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      setPan({
        x: sx - ((sx - pan.x) / zoom) * nextZ,
        y: sy - ((sy - pan.y) / zoom) * nextZ,
      });
      setZoom(nextZ);
    } else {
      setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }));
    }
  };

  const cursorClass =
    spacePressed || activeTool === 'hand'
      ? 'cursor-grab active:cursor-grabbing'
      : activeTool === 'zoom'
      ? 'cursor-zoom-in'
      : activeTool === 'select' || activeTool === 'transform'
      ? 'cursor-default'
      : activeTool === 'text'
      ? 'cursor-text'
      : 'cursor-crosshair';

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#23252A] relative">
      {/* Stage Top Breadcrumb & Viewport Controls */}
      <div className="h-9 px-3 bg-[#1C1E23] border-b border-[#2B2E35] flex items-center justify-between gap-4 select-none shrink-0">
        <div className="flex items-center gap-1.5 text-xs">
          {editBreadcrumb.map((crumb, idx) => {
            const isLast = idx === editBreadcrumb.length - 1;
            return (
              <React.Fragment key={crumb + idx}>
                {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-neutral-500" />}
                <button
                  type="button"
                  onClick={() => !isLast && onExitToBreadcrumbIndex(idx)}
                  className={`px-1.5 py-0.5 rounded whitespace-nowrap ${
                    isLast
                      ? 'font-semibold text-neutral-100 cursor-default'
                      : 'text-blue-400 hover:text-blue-300 hover:bg-[#272A31] cursor-pointer'
                  }`}
                >
                  {crumb}
                </button>
              </React.Fragment>
            );
          })}
          {editBreadcrumb.length > 1 && (
            <span className="ml-2 text-[11px] text-amber-400 font-medium">
              Editing Symbol Timeline
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowGrid((g) => !g)}
            title="Toggle Stage Grid"
            className={`p-1.5 rounded text-xs transition-colors cursor-pointer ${
              showGrid ? 'bg-blue-600/25 text-blue-300' : 'text-neutral-400 hover:text-white hover:bg-[#272A31]'
            }`}
          >
            <Grid className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setClipToStage((c) => !c)}
            title="Clip Content Outside Stage"
            className={`p-1.5 rounded text-xs transition-colors cursor-pointer ${
              clipToStage ? 'bg-blue-600/25 text-blue-300' : 'text-neutral-400 hover:text-white hover:bg-[#272A31]'
            }`}
          >
            <Crop className="w-3.5 h-3.5" />
          </button>

          <select
            value={renderQuality}
            onChange={(e) => onChangeRenderQuality(e.target.value as RenderQuality)}
            title="Renderer Quality Mode"
            className="px-2 py-0.5 text-xs rounded bg-[#141517] border border-[#32363F] text-neutral-200 focus:outline-none cursor-pointer"
          >
            <option value="draft">Draft</option>
            <option value="high">High</option>
            <option value="ultra">Ultra 2×</option>
          </select>

          <div className="h-4 w-px bg-[#2E3138] mx-1" />

          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.15, z * 0.85))}
            title="Zoom Out"
            className="p-1 rounded text-neutral-400 hover:text-white hover:bg-[#272A31] cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <select
            value={Math.round(zoom * 100)}
            onChange={(e) => {
              const val = e.target.value;
              if (val === 'fit') {
                fitStageToView();
              } else {
                const nextZ = Number(val) / 100;
                setZoom(nextZ);
                setPan({
                  x: (viewport.width - project.width * nextZ) / 2,
                  y: (viewport.height - project.height * nextZ) / 2,
                });
              }
            }}
            className="px-2 py-0.5 text-xs font-mono-tabular rounded bg-[#141517] border border-[#32363F] text-neutral-200 focus:outline-none"
          >
            <option value={Math.round(zoom * 100)}>{Math.round(zoom * 100)}%</option>
            <option value="fit">Fit in Window</option>
            <option value="50">50%</option>
            <option value="100">100%</option>
            <option value="200">200%</option>
          </select>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(6, z * 1.15))}
            title="Zoom In"
            className="p-1 rounded text-neutral-400 hover:text-white hover:bg-[#272A31] cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={fitStageToView}
            title="Fit Stage in Window"
            className="p-1 rounded text-neutral-400 hover:text-white hover:bg-[#272A31] cursor-pointer"
          >
            <Maximize className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Canvas Container */}
      <div ref={containerRef} className="flex-1 relative overflow-hidden">
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onDoubleClick={handleDoubleClick}
          onWheel={handleWheel}
          className={`w-full h-full block touch-none ${cursorClass}`}
        />

        {editingText && (
          <div
            style={{ left: editingText.screenX, top: editingText.screenY }}
            className="absolute z-30 bg-[#1B1D22] border border-blue-500 rounded-md p-2 shadow-xl flex items-center gap-2"
          >
            <input
              autoFocus
              value={editingText.value}
              onChange={(e) => setEditingText({ ...editingText, value: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  onUpdateElement(
                    editingText.id,
                    (el) => (el.kind === 'text' ? { ...el, text: editingText.value } : el),
                    true
                  );
                  setEditingText(null);
                }
                if (e.key === 'Escape') setEditingText(null);
              }}
              className="px-2 py-1 text-xs bg-[#111214] border border-[#32363F] rounded text-white focus:outline-none w-48"
            />
            <button
              type="button"
              onClick={() => {
                onUpdateElement(
                  editingText.id,
                  (el) => (el.kind === 'text' ? { ...el, text: editingText.value } : el),
                  true
                );
                setEditingText(null);
              }}
              className="px-2.5 py-1 text-xs font-medium bg-blue-600 text-white rounded hover:bg-blue-500 cursor-pointer"
            >
              Apply
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
