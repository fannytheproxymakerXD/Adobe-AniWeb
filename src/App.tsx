import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Download, Film, FolderDown, Loader2, X } from 'lucide-react';
import type {
  FlaBitmapInstance,
  FlaElement,
  FlaLayer,
  FlaProject,
  FlaSymbolInstance,
  FlaSymbolItem,
  FlaTimeline,
  RenderQuality,
  StudioTool,
} from './types/fla';
import { exportFlaFile, nextId, parseFlaFile } from './utils/flaParser';
import { createSampleBfbIntroProject } from './utils/sampleFlas';
import {
  addLayerToTimeline,
  clearKeyframeAt,
  cloneElementWithOffset,
  evaluateLayerAtFrame,
  getTimelineTotalFrames,
  insertFrameAt,
  insertKeyframeAt,
  removeFrameAt,
  setFrameTween,
  updateElementsAtFrame,
} from './utils/timelineEngine';
import { IDENTITY_MATRIX } from './utils/matrixMath';
import { renderProjectFrame, resolveLibraryItem } from './utils/canvasRenderer';
import { exportTimelineToWebm } from './utils/webmExporter';
import { stopAllAudio, triggerTimelineFrameAudio } from './utils/audioEngine';
import { WelcomeModal, type RecentProjectMeta } from './components/WelcomeModal';
import { TopBar } from './components/TopBar';
import { Toolbar } from './components/Toolbar';
import { StageCanvas } from './components/StageCanvas';
import { TimelinePanel } from './components/TimelinePanel';
import { RightPanel } from './components/RightPanel';
import { TestMovieModal } from './components/TestMovieModal';
import { FramePickerModal } from './components/FramePickerModal';

const RECENT_INDEX_KEY = 'abode_aniweb_recent_index_v1';
const PROJECT_STORAGE_PREFIX = 'abode_aniweb_proj_';

function loadRecentIndex(): RecentProjectMeta[] {
  try {
    const raw = localStorage.getItem(RECENT_INDEX_KEY);
    return raw ? (JSON.parse(raw) as RecentProjectMeta[]) : [];
  } catch {
    return [];
  }
}

function saveProjectToLocal(project: FlaProject): RecentProjectMeta[] {
  try {
    const meta: RecentProjectMeta = {
      id: project.id,
      name: project.name,
      width: project.width,
      height: project.height,
      frameRate: project.frameRate,
      lastModified: Date.now(),
    };
    const existing = loadRecentIndex().filter((r) => r.id !== project.id);
    const updated = [meta, ...existing].slice(0, 6);
    localStorage.setItem(RECENT_INDEX_KEY, JSON.stringify(updated));
    localStorage.setItem(PROJECT_STORAGE_PREFIX + project.id, JSON.stringify(project));
    return updated;
  } catch {
    return loadRecentIndex();
  }
}

export default function App() {
  const [project, setProject] = useState<FlaProject>(() => createSampleBfbIntroProject());
  const [showWelcome, setShowWelcome] = useState(true);
  const [hasChosenInitialProject, setHasChosenInitialProject] = useState(false);
  const [recentProjects, setRecentProjects] = useState<RecentProjectMeta[]>(() => loadRecentIndex());

  // Undo / Redo Stacks
  const [past, setPast] = useState<FlaProject[]>([]);
  const [future, setFuture] = useState<FlaProject[]>([]);

  // Studio Navigation & Playback State
  const [symbolStack, setSymbolStack] = useState<string[]>([]);
  const [currentFrame, setCurrentFrame] = useState(0);
  const [activeLayerId, setActiveLayerId] = useState<string>(
    () => project.scenes[0]?.layers[0]?.id || ''
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [loopPlayback, setLoopPlayback] = useState(true);
  const [onionSkin, setOnionSkin] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const lastAudioFrameRef = useRef(-1);

  // Active Tool & Styles
  const [activeTool, setActiveTool] = useState<StudioTool>('select');
  const [fillColor, setFillColor] = useState('#2563EB');
  const [strokeColor, setStrokeColor] = useState('#0F172A');
  const [strokeWeight, setStrokeWeight] = useState(3);
  const [selectedElementId, setSelectedElementId] = useState<string | null>(null);
  const clipboardRef = useRef<FlaElement | null>(null);

  // Modals & Notifications
  const [showTestMovie, setShowTestMovie] = useState(false);
  const [showFramePicker, setShowFramePicker] = useState(false);
  const [framePickerSymbolName, setFramePickerSymbolName] = useState<string | null>(null);
  const [renderQuality, setRenderQuality] = useState<RenderQuality>('high');
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<{ current: number; total: number } | null>(
    null
  );
  const [exportReady, setExportReady] = useState<{
    url: string;
    blob: Blob;
    filename: string;
    frames: number;
    durationSec: number;
  } | null>(null);
  const exportCancelRef = useRef(false);
  const exportUrlRef = useRef<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    return () => {
      if (exportUrlRef.current) {
        URL.revokeObjectURL(exportUrlRef.current);
        exportUrlRef.current = null;
      }
    };
  }, []);

  const showToast = useCallback((kind: 'success' | 'error', text: string) => {
    setToast({ kind, text });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Resolve Active Timeline (Scene or Nested Symbol)
  const currentScene = project.scenes[project.currentSceneIndex] || project.scenes[0];
  const topSymbolName = symbolStack.length > 0 ? symbolStack[symbolStack.length - 1] : null;
  const topSymbolItem = topSymbolName ? project.library[topSymbolName] : undefined;
  const activeTimeline: FlaTimeline =
    topSymbolItem && topSymbolItem.kind === 'symbol' ? topSymbolItem.timeline : currentScene;

  // Keep activeLayerId valid whenever timeline switches
  useEffect(() => {
    if (!activeTimeline.layers.some((l) => l.id === activeLayerId)) {
      setActiveLayerId(activeTimeline.layers[0]?.id || '');
    }
  }, [activeTimeline, activeLayerId]);

  const mutateProject = useCallback(
    (updater: (prev: FlaProject) => FlaProject, recordHistory = true) => {
      setProject((prev) => {
        const next = updater(prev);
        if (recordHistory) {
          setPast((h) => [...h.slice(-35), prev]);
          setFuture([]);
        }
        return { ...next, lastModified: Date.now() };
      });
    },
    []
  );

  const mutateActiveTimeline = useCallback(
    (updater: (tl: FlaTimeline) => FlaTimeline, recordHistory = true) => {
      mutateProject((prev) => {
        if (topSymbolName) {
          const item = prev.library[topSymbolName];
          if (!item || item.kind !== 'symbol') return prev;
          return {
            ...prev,
            library: {
              ...prev.library,
              [topSymbolName]: {
                ...item,
                timeline: updater(item.timeline),
              },
            },
          };
        }
        return {
          ...prev,
          scenes: prev.scenes.map((sc, idx) =>
            idx === prev.currentSceneIndex ? updater(sc) : sc
          ),
        };
      }, recordHistory);
    },
    [mutateProject, topSymbolName]
  );

  const handleUndo = useCallback(() => {
    setPast((p) => {
      if (p.length === 0) return p;
      const previous = p[p.length - 1];
      setFuture((f) => [project, ...f]);
      setProject(previous);
      setSelectedElementId(null);
      return p.slice(0, -1);
    });
  }, [project]);

  const handleRedo = useCallback(() => {
    setFuture((f) => {
      if (f.length === 0) return f;
      const next = f[0];
      setPast((p) => [...p, project]);
      setProject(next);
      setSelectedElementId(null);
      return f.slice(1);
    });
  }, [project]);

  const openProject = useCallback(
    (newProj: FlaProject) => {
      setProject(newProj);
      setPast([]);
      setFuture([]);
      setSymbolStack([]);
      setCurrentFrame(0);
      setIsPlaying(false);
      setSelectedElementId(null);
      setActiveLayerId(newProj.scenes[0]?.layers[0]?.id || '');
      setShowWelcome(false);
      setHasChosenInitialProject(true);
      setRecentProjects(saveProjectToLocal(newProj));

      const symCount = Object.values(newProj.library).filter((x) => x.kind === 'symbol').length;
      const bmpCount = Object.values(newProj.library).filter((x) => x.kind === 'bitmap').length;
      const sndCount = Object.values(newProj.library).filter((x) => x.kind === 'sound').length;
      const layerCount = newProj.scenes[0]?.layers.length || 1;
      const totalF = getTimelineTotalFrames(newProj.scenes[0]);
      const extraAssets = [
        bmpCount > 0 ? `${bmpCount} bitmaps` : '',
        sndCount > 0 ? `${sndCount} sounds` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      showToast(
        'success',
        `Opened "${newProj.name}" · ${layerCount} layers · ${totalF} frames · ${symCount} symbols${extraAssets ? ` · ${extraAssets}` : ''}`
      );
    },
    [showToast]
  );

  const handleLoadRecent = useCallback(
    (id: string) => {
      try {
        const raw = localStorage.getItem(PROJECT_STORAGE_PREFIX + id);
        if (!raw) {
          showToast('error', 'Saved project data was cleared from browser storage.');
          return;
        }
        const parsed = JSON.parse(raw) as FlaProject;
        openProject(parsed);
      } catch {
        showToast('error', 'Failed to restore saved project.');
      }
    },
    [openProject, showToast]
  );

  const handleLoadFlaFile = useCallback(
    async (file: File) => {
      try {
        const loaded = await parseFlaFile(file);
        openProject(loaded);
      } catch (err) {
        showToast(
          'error',
          err instanceof Error ? err.message : 'Unable to parse .fla file.'
        );
      }
    },
    [openProject, showToast]
  );

  const triggerUrlDownload = useCallback((url: string, filename: string) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, []);

  const handleSaveFla = useCallback(async () => {
    try {
      setRecentProjects(saveProjectToLocal(project));
      const blob = await exportFlaFile(project);
      const url = URL.createObjectURL(blob);
      const safeName = project.name.replace(/[^a-zA-Z0-9_\- ]/g, '').trim() || 'Animation';
      triggerUrlDownload(url, `${safeName}.fla`);
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      showToast('success', `Saved ${safeName}.fla archive`);
    } catch {
      showToast('error', 'Failed to export .fla archive.');
    }
  }, [project, showToast, triggerUrlDownload]);

  const handleExportPng = useCallback(() => {
    const canvas = document.createElement('canvas');
    canvas.width = project.width;
    canvas.height = project.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    renderProjectFrame(ctx, project, activeTimeline, currentFrame, {
      showBackground: true,
      showGuides: false,
      quality: 'ultra',
    });
    const safeName = project.name.replace(/[^a-zA-Z0-9_\- ]/g, '').trim() || 'Animation';
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      triggerUrlDownload(url, `${safeName}_frame_${currentFrame + 1}.png`);
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      showToast('success', `Exported Frame ${currentFrame + 1} as PNG`);
    }, 'image/png');
  }, [project, activeTimeline, currentFrame, showToast, triggerUrlDownload]);

  const closeExportReady = useCallback(() => {
    setExportReady(null);
    if (exportUrlRef.current) {
      URL.revokeObjectURL(exportUrlRef.current);
      exportUrlRef.current = null;
    }
  }, []);

  const handleSaveWebmAs = useCallback(async () => {
    if (!exportReady) return;
    const picker = (
      window as Window & {
        showSaveFilePicker?: (opts: {
          suggestedName?: string;
          types?: Array<{ description: string; accept: Record<string, string[]> }>;
        }) => Promise<{
          createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }>;
        }>;
      }
    ).showSaveFilePicker;

    if (typeof picker === 'function') {
      try {
        const handle = await picker({
          suggestedName: exportReady.filename,
          types: [
            {
              description: 'WebM Video',
              accept: { 'video/webm': ['.webm'] },
            },
          ],
        });
        const writable = await handle.createWritable();
        await writable.write(exportReady.blob);
        await writable.close();
        showToast('success', `Saved ${exportReady.filename}`);
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }
    }
    triggerUrlDownload(exportReady.url, exportReady.filename);
  }, [exportReady, showToast, triggerUrlDownload]);

  const handleExportWebm = useCallback(async () => {
    if (exportUrlRef.current) {
      URL.revokeObjectURL(exportUrlRef.current);
      exportUrlRef.current = null;
    }
    setExportReady(null);
    exportCancelRef.current = false;
    setIsExporting(true);

    const totalFrames = Math.max(1, getTimelineTotalFrames(currentScene));
    setExportProgress({ current: 0, total: totalFrames });
    let lastProgressReport = 0;

    try {
      const result = await exportTimelineToWebm({
        project,
        scene: currentScene,
        quality: renderQuality === 'draft' ? 'draft' : 'high',
        isCancelled: () => exportCancelRef.current,
        onProgress: (current, total) => {
          const now = performance.now();
          if (current === total || now - lastProgressReport >= 60) {
            lastProgressReport = now;
            setExportProgress({ current, total });
          }
        },
      });

      if (!result) {
        if (exportCancelRef.current) {
          showToast('error', 'WebM export cancelled.');
        }
        return;
      }

      const safeName = project.name.replace(/[^a-zA-Z0-9_\- ]/g, '').trim() || 'Animation';
      const filename = `${safeName}.webm`;
      const url = URL.createObjectURL(result.blob);
      exportUrlRef.current = url;

      // Trigger direct instant download immediately without opening about:blank
      triggerUrlDownload(url, filename);

      setExportReady({
        url,
        blob: result.blob,
        filename,
        frames: result.frames,
        durationSec: result.durationSec,
      });
      showToast('success', `Exported ${filename} (${result.frames} frames)`);
    } catch (err) {
      showToast(
        'error',
        err instanceof Error ? err.message : 'Failed to render WebM video.'
      );
    } finally {
      setIsExporting(false);
      setExportProgress(null);
    }
  }, [project, currentScene, renderQuality, showToast, triggerUrlDownload]);

  // Playback Loop (VSync requestAnimationFrame accumulator locked to project FPS)
  useEffect(() => {
    if (!isPlaying) {
      stopAllAudio();
      lastAudioFrameRef.current = -1;
      return;
    }
    const total = Math.max(1, getTimelineTotalFrames(activeTimeline));
    const frameDurationMs = 1000 / Math.max(1, project.frameRate);
    let rafId = 0;
    let lastTime = performance.now();
    let accum = 0;

    const tick = (now: number) => {
      const delta = Math.min(100, now - lastTime);
      lastTime = now;
      accum += delta;

      if (accum >= frameDurationMs) {
        const steps = Math.floor(accum / frameDurationMs);
        accum -= steps * frameDurationMs;

        setCurrentFrame((f) => {
          const next = f + steps;
          if (next >= total) {
            if (!loopPlayback) {
              setIsPlaying(false);
              stopAllAudio();
              return total - 1;
            }
            stopAllAudio();
            return next % total;
          }
          return next;
        });
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      stopAllAudio();
    };
  }, [isPlaying, activeTimeline, project.frameRate, loopPlayback]);

  // Trigger timeline sounds on frame entry while playing
  useEffect(() => {
    if (!isPlaying || isMuted) return;
    if (lastAudioFrameRef.current !== currentFrame) {
      lastAudioFrameRef.current = currentFrame;
      triggerTimelineFrameAudio(activeTimeline, currentFrame, project.library, isMuted);
    }
  }, [isPlaying, isMuted, currentFrame, activeTimeline, project.library]);

  // Element Mutations
  const handleCommitElement = useCallback(
    (element: FlaElement) => {
      mutateActiveTimeline(
        (tl) =>
          updateElementsAtFrame(tl, activeLayerId, currentFrame, (els) => [...els, element]),
        true
      );
    },
    [mutateActiveTimeline, activeLayerId, currentFrame]
  );

  const handleUpdateElement = useCallback(
    (elementId: string, updater: (el: FlaElement) => FlaElement, recordHistory = true) => {
      mutateActiveTimeline((tl) => {
        // Locate which layer holds elementId at currentFrame
        let targetLayerId = activeLayerId;
        for (const l of tl.layers) {
          const ev = evaluateLayerAtFrame(l, currentFrame);
          if (ev.elements.some((e) => e.id === elementId)) {
            targetLayerId = l.id;
            break;
          }
        }
        return updateElementsAtFrame(tl, targetLayerId, currentFrame, (els) =>
          els.map((e) => (e.id === elementId ? updater(e) : e))
        );
      }, recordHistory);
    },
    [mutateActiveTimeline, activeLayerId, currentFrame]
  );

  const handleDeleteElement = useCallback(
    (elementId: string) => {
      mutateActiveTimeline((tl) => {
        let targetLayerId = activeLayerId;
        for (const l of tl.layers) {
          const ev = evaluateLayerAtFrame(l, currentFrame);
          if (ev.elements.some((e) => e.id === elementId)) {
            targetLayerId = l.id;
            break;
          }
        }
        return updateElementsAtFrame(tl, targetLayerId, currentFrame, (els) =>
          els.filter((e) => e.id !== elementId)
        );
      }, true);
      if (selectedElementId === elementId) setSelectedElementId(null);
    },
    [mutateActiveTimeline, activeLayerId, currentFrame, selectedElementId]
  );

  const handleConvertToSymbol = useCallback(
    (elementId: string, symbolName: string, itemType: FlaSymbolItem['itemType']) => {
      mutateProject((prev) => {
        const sceneOrSym = topSymbolName
          ? (prev.library[topSymbolName] as FlaSymbolItem | undefined)?.timeline
          : prev.scenes[prev.currentSceneIndex];
        if (!sceneOrSym) return prev;

        let foundEl: FlaElement | null = null;
        let foundLayerId = activeLayerId;
        for (const l of sceneOrSym.layers) {
          const ev = evaluateLayerAtFrame(l, currentFrame);
          const match = ev.elements.find((e) => e.id === elementId);
          if (match) {
            foundEl = match;
            foundLayerId = l.id;
            break;
          }
        }
        if (!foundEl) return prev;

        let uniqueName = symbolName;
        let suffix = 2;
        while (prev.library[uniqueName]) {
          uniqueName = `${symbolName} ${suffix++}`;
        }

        // Put element inside symbol centered around origin
        const innerEl: FlaElement = {
          ...JSON.parse(JSON.stringify(foundEl)),
          id: nextId(foundEl.kind),
          matrix: { ...IDENTITY_MATRIX },
        };

        const symItem: FlaSymbolItem = {
          kind: 'symbol',
          name: uniqueName,
          itemType,
          timeline: {
            name: uniqueName,
            layers: [
              {
                id: nextId('layer'),
                name: 'Layer 1',
                color: '#4F80FF',
                visible: true,
                locked: false,
                outline: false,
                layerType: 'normal',
                frames: [
                  {
                    index: 0,
                    duration: 1,
                    tweenType: 'none',
                    acceleration: 0,
                    elements: [innerEl],
                  },
                ],
              },
            ],
          },
        };

        const instance: FlaSymbolInstance = {
          id: nextId('sym'),
          kind: 'symbol',
          libraryItemName: uniqueName,
          symbolType: itemType,
          loop: 'loop',
          firstFrame: 0,
          matrix: { ...foundEl.matrix },
          transformationPoint: { ...foundEl.transformationPoint },
          alphaMultiplier: 1,
        };

        const updatedTl = updateElementsAtFrame(sceneOrSym, foundLayerId, currentFrame, (els) =>
          els.map((e) => (e.id === elementId ? instance : e))
        );

        setSelectedElementId(instance.id);

        if (topSymbolName) {
          const parentSym = prev.library[topSymbolName] as FlaSymbolItem;
          return {
            ...prev,
            library: {
              ...prev.library,
              [uniqueName]: symItem,
              [topSymbolName]: { ...parentSym, timeline: updatedTl },
            },
          };
        }

        return {
          ...prev,
          library: { ...prev.library, [uniqueName]: symItem },
          scenes: prev.scenes.map((sc, idx) =>
            idx === prev.currentSceneIndex ? updatedTl : sc
          ),
        };
      }, true);
    },
    [mutateProject, topSymbolName, activeLayerId, currentFrame]
  );

  const handleBreakApartSymbol = useCallback(
    (elementId: string) => {
      mutateActiveTimeline((tl) => {
        for (const l of tl.layers) {
          const ev = evaluateLayerAtFrame(l, currentFrame);
          const symInst = ev.elements.find((e) => e.id === elementId);
          if (symInst && symInst.kind === 'symbol') {
            const item = resolveLibraryItem(project.library, symInst.libraryItemName);
            if (!item || item.kind !== 'symbol') return tl;
            const extracted: FlaElement[] = [];
            for (const subL of item.timeline.layers) {
              const subEv = evaluateLayerAtFrame(subL, symInst.firstFrame);
              for (const child of subEv.elements) {
                const clone = JSON.parse(JSON.stringify(child)) as FlaElement;
                clone.id = nextId(clone.kind);
                clone.matrix = {
                  ...clone.matrix,
                  tx: clone.matrix.tx + symInst.matrix.tx,
                  ty: clone.matrix.ty + symInst.matrix.ty,
                };
                extracted.push(clone);
              }
            }
            return updateElementsAtFrame(tl, l.id, currentFrame, (els) =>
              els.flatMap((e) => (e.id === elementId ? extracted : [e]))
            );
          }
        }
        return tl;
      }, true);
      setSelectedElementId(null);
    },
    [mutateActiveTimeline, currentFrame, project.library]
  );

  const handlePlaceLibraryItem = useCallback(
    (itemName: string) => {
      const item = project.library[itemName];
      if (!item || item.kind === 'sound') return;

      let el: FlaElement;
      if (item.kind === 'symbol') {
        const inst: FlaSymbolInstance = {
          id: nextId('sym'),
          kind: 'symbol',
          libraryItemName: item.name,
          symbolType: item.itemType,
          loop: 'loop',
          firstFrame: 0,
          matrix: { ...IDENTITY_MATRIX, tx: project.width / 2, ty: project.height / 2 },
          transformationPoint: { x: 0, y: 0 },
          alphaMultiplier: 1,
        };
        el = inst;
      } else {
        const bmp: FlaBitmapInstance = {
          id: nextId('bmp'),
          kind: 'bitmap',
          libraryItemName: item.name,
          matrix: {
            ...IDENTITY_MATRIX,
            tx: (project.width - item.width) / 2,
            ty: (project.height - item.height) / 2,
          },
          transformationPoint: { x: item.width / 2, y: item.height / 2 },
        };
        el = bmp;
      }
      handleCommitElement(el);
      setSelectedElementId(el.id);
    },
    [project.library, project.width, project.height, handleCommitElement]
  );

  const handlePlaceSymbolPose = useCallback(
    (symbolName: string, firstFrame: number, loopMode: FlaSymbolInstance['loop']) => {
      const resolved = resolveLibraryItem(project.library, symbolName);
      if (!resolved || resolved.kind !== 'symbol') return;
      const inst: FlaSymbolInstance = {
        id: nextId('sym'),
        kind: 'symbol',
        libraryItemName: resolved.name,
        symbolType: resolved.itemType,
        loop: loopMode,
        firstFrame,
        matrix: { ...IDENTITY_MATRIX, tx: project.width / 2, ty: project.height / 2 },
        transformationPoint: { x: 0, y: 0 },
        alphaMultiplier: 1,
      };
      handleCommitElement(inst);
      setSelectedElementId(inst.id);
      showToast('success', `Placed ${resolved.name} (Frame ${firstFrame + 1})`);
    },
    [project.library, project.width, project.height, handleCommitElement, showToast]
  );

  const handleImportBitmap = useCallback(
    (file: File) => {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = reader.result as string;
        const img = new Image();
        img.onload = () => {
          mutateProject((prev) => {
            const item = {
              kind: 'bitmap' as const,
              name: file.name,
              width: img.naturalWidth || 200,
              height: img.naturalHeight || 200,
              dataUrl,
              href: file.name,
            };
            return {
              ...prev,
              library: { ...prev.library, [file.name]: item },
            };
          }, true);
          showToast('success', `Imported "${file.name}" into Library`);
        };
        img.src = dataUrl;
      };
      reader.readAsDataURL(file);
    },
    [mutateProject, showToast]
  );

  // Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        setShowTestMovie(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && selectedElementId) {
        for (const l of activeTimeline.layers) {
          const ev = evaluateLayerAtFrame(l, currentFrame);
          const match = ev.elements.find((x) => x.id === selectedElementId);
          if (match) {
            clipboardRef.current = match;
            break;
          }
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && clipboardRef.current) {
        e.preventDefault();
        const pasted = cloneElementWithOffset(clipboardRef.current, 24, 24);
        handleCommitElement(pasted);
        setSelectedElementId(pasted.id);
        return;
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        setIsPlaying((p) => !p);
        return;
      }
      if (e.key === 'F5') {
        e.preventDefault();
        mutateActiveTimeline((tl) =>
          e.shiftKey
            ? removeFrameAt(tl, activeLayerId, currentFrame)
            : insertFrameAt(tl, activeLayerId, currentFrame)
        );
        return;
      }
      if (e.key === 'F6') {
        e.preventDefault();
        mutateActiveTimeline((tl) => insertKeyframeAt(tl, activeLayerId, currentFrame, false));
        return;
      }
      if (e.key === 'F7') {
        e.preventDefault();
        mutateActiveTimeline((tl) => insertKeyframeAt(tl, activeLayerId, currentFrame, true));
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedElementId) {
        e.preventDefault();
        handleDeleteElement(selectedElementId);
        return;
      }
      if (e.key === ',') {
        setCurrentFrame((f) => Math.max(0, f - 1));
        return;
      }
      if (e.key === '.') {
        setCurrentFrame((f) => f + 1);
        return;
      }

      const keyMap: Record<string, StudioTool> = {
        v: 'select',
        q: 'transform',
        b: 'brush',
        n: 'line',
        r: 'rect',
        o: 'oval',
        t: 'text',
        k: 'bucket',
        i: 'eyedropper',
        e: 'eraser',
        h: 'hand',
        z: 'zoom',
      };
      const mapped = keyMap[e.key.toLowerCase()];
      if (mapped && !e.ctrlKey && !e.metaKey) {
        setActiveTool(mapped);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleUndo,
    handleRedo,
    selectedElementId,
    activeTimeline,
    currentFrame,
    handleCommitElement,
    mutateActiveTimeline,
    activeLayerId,
    handleDeleteElement,
  ]);

  const editBreadcrumb = [currentScene.name, ...symbolStack];

  let selectedSymbolInstance: FlaSymbolInstance | null = null;
  if (selectedElementId) {
    for (const l of activeTimeline.layers) {
      const ev = evaluateLayerAtFrame(l, currentFrame);
      const match = ev.elements.find((e) => e.id === selectedElementId);
      if (match && match.kind === 'symbol') {
        selectedSymbolInstance = match;
        break;
      }
    }
  }
  const resolvedPickerSymbol = framePickerSymbolName
    ? resolveLibraryItem(project.library, framePickerSymbolName)
    : selectedSymbolInstance
    ? resolveLibraryItem(project.library, selectedSymbolInstance.libraryItemName)
    : Object.values(project.library).find((item): item is FlaSymbolItem => item.kind === 'symbol');
  const pickerSymbolItem =
    resolvedPickerSymbol && resolvedPickerSymbol.kind === 'symbol' ? resolvedPickerSymbol : null;

  const handleOpenFramePicker = useCallback(
    (symbolName?: string) => {
      if (symbolName) {
        setFramePickerSymbolName(symbolName);
      } else if (selectedSymbolInstance) {
        setFramePickerSymbolName(selectedSymbolInstance.libraryItemName);
      } else {
        const firstSym = Object.values(project.library).find(
          (item): item is FlaSymbolItem => item.kind === 'symbol'
        );
        setFramePickerSymbolName(firstSym ? firstSym.name : null);
      }
      setShowFramePicker(true);
    },
    [selectedSymbolInstance, project.library]
  );

  return (
    <div
      className="h-screen w-screen flex flex-col bg-[#141517] text-neutral-100 overflow-hidden"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        const f = e.dataTransfer.files?.[0];
        if (f && /\.(fla|xfl|xml)$/i.test(f.name)) {
          e.preventDefault();
          handleLoadFlaFile(f);
        }
      }}
    >
      <TopBar
        project={project}
        canUndo={past.length > 0}
        canRedo={future.length > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onShowWelcome={() => setShowWelcome(true)}
        onLoadFlaFile={handleLoadFlaFile}
        onSaveFla={handleSaveFla}
        onExportPng={handleExportPng}
        onExportWebm={handleExportWebm}
        onOpenFramePicker={() => handleOpenFramePicker()}
        onTestMovie={() => {
          setIsPlaying(false);
          stopAllAudio();
          setShowTestMovie(true);
        }}
        onSwitchScene={(idx) => {
          setSymbolStack([]);
          setCurrentFrame(0);
          setSelectedElementId(null);
          mutateProject((p) => ({ ...p, currentSceneIndex: idx }), false);
        }}
        onRenameProject={(name) => mutateProject((p) => ({ ...p, name }), true)}
        isExporting={isExporting}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <Toolbar
          activeTool={activeTool}
          onSelectTool={setActiveTool}
          fillColor={fillColor}
          strokeColor={strokeColor}
          onChangeFillColor={setFillColor}
          onChangeStrokeColor={setStrokeColor}
          onSwapColors={() => {
            setFillColor(strokeColor);
            setStrokeColor(fillColor);
          }}
        />

        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <StageCanvas
            project={project}
            activeTimeline={activeTimeline}
            editBreadcrumb={editBreadcrumb}
            onExitToBreadcrumbIndex={(idx) => {
              setSymbolStack((s) => s.slice(0, idx));
              setCurrentFrame(0);
              setSelectedElementId(null);
            }}
            onEnterSymbol={(symName) => {
              const resolved = resolveLibraryItem(project.library, symName);
              if (resolved?.kind === 'symbol') {
                setSymbolStack((s) => [...s, resolved.name]);
                setCurrentFrame(0);
                setSelectedElementId(null);
              }
            }}
            currentFrame={currentFrame}
            activeLayerId={activeLayerId}
            activeTool={activeTool}
            fillColor={fillColor}
            strokeColor={strokeColor}
            strokeWeight={strokeWeight}
            onionSkin={onionSkin}
            isPlaying={isPlaying}
            selectedElementId={selectedElementId}
            onSelectElement={(elId, lId) => {
              setSelectedElementId(elId);
              if (lId) setActiveLayerId(lId);
            }}
            onCommitElement={handleCommitElement}
            onUpdateElement={handleUpdateElement}
            onDeleteElement={handleDeleteElement}
            onSampleColor={(f, s) => {
              if (f) setFillColor(f);
              if (s) setStrokeColor(s);
            }}
            renderQuality={renderQuality}
            onChangeRenderQuality={setRenderQuality}
          />

          <TimelinePanel
            timeline={activeTimeline}
            frameRate={project.frameRate}
            currentFrame={currentFrame}
            activeLayerId={activeLayerId}
            isPlaying={isPlaying}
            loopPlayback={loopPlayback}
            onionSkin={onionSkin}
            isMuted={isMuted}
            onSelectFrame={(fIdx, lId) => {
              setCurrentFrame(fIdx);
              if (lId) setActiveLayerId(lId);
            }}
            onSelectLayer={setActiveLayerId}
            onTogglePlay={() => setIsPlaying((p) => !p)}
            onToggleLoop={() => setLoopPlayback((l) => !l)}
            onToggleOnionSkin={() => setOnionSkin((o) => !o)}
            onToggleMute={() =>
              setIsMuted((m) => {
                if (!m) stopAllAudio();
                return !m;
              })
            }
            onInsertFrame={() =>
              mutateActiveTimeline((tl) => insertFrameAt(tl, activeLayerId, currentFrame))
            }
            onRemoveFrame={() =>
              mutateActiveTimeline((tl) => removeFrameAt(tl, activeLayerId, currentFrame))
            }
            onInsertKeyframe={() =>
              mutateActiveTimeline((tl) => insertKeyframeAt(tl, activeLayerId, currentFrame, false))
            }
            onInsertBlankKeyframe={() =>
              mutateActiveTimeline((tl) => insertKeyframeAt(tl, activeLayerId, currentFrame, true))
            }
            onClearKeyframe={() =>
              mutateActiveTimeline((tl) => clearKeyframeAt(tl, activeLayerId, currentFrame))
            }
            onSetTween={(tw) =>
              mutateActiveTimeline((tl) => setFrameTween(tl, activeLayerId, currentFrame, tw))
            }
            onAddLayer={(type = 'normal') => {
              mutateActiveTimeline((tl) => {
                const { timeline: nextTl, newLayerId } = addLayerToTimeline(tl, undefined, type);
                setActiveLayerId(newLayerId);
                return nextTl;
              });
            }}
            onDeleteLayer={(id) => {
              mutateActiveTimeline((tl) => {
                if (tl.layers.length <= 1) return tl;
                return { ...tl, layers: tl.layers.filter((l) => l.id !== id) };
              });
            }}
            onToggleLayerProp={(id, prop) => {
              mutateActiveTimeline(
                (tl) => ({
                  ...tl,
                  layers: tl.layers.map((l) => (l.id === id ? { ...l, [prop]: !l[prop] } : l)),
                }),
                false
              );
            }}
            onRenameLayer={(id, name) => {
              mutateActiveTimeline((tl) => ({
                ...tl,
                layers: tl.layers.map((l) => (l.id === id ? { ...l, name } : l)),
              }));
            }}
            onReorderLayer={(fromIdx, toIdx) => {
              mutateActiveTimeline((tl) => {
                const next = [...tl.layers];
                const [moved] = next.splice(fromIdx, 1);
                next.splice(toIdx, 0, moved);
                return { ...tl, layers: next };
              });
            }}
          />
        </div>

        <RightPanel
          project={project}
          activeTimeline={activeTimeline}
          currentFrame={currentFrame}
          activeLayerId={activeLayerId}
          selectedElementId={selectedElementId}
          strokeWeight={strokeWeight}
          onChangeStrokeWeight={setStrokeWeight}
          onUpdateDocument={(patch) => mutateProject((p) => ({ ...p, ...patch }), true)}
          onUpdateFrameMeta={(patch) => {
            mutateActiveTimeline((tl) => ({
              ...tl,
              layers: tl.layers.map((l) => {
                if (l.id !== activeLayerId) return l;
                return {
                  ...l,
                  frames: l.frames.map((f) => {
                    if (currentFrame >= f.index && currentFrame < f.index + f.duration) {
                      return {
                        ...f,
                        name: patch.name !== undefined ? patch.name || undefined : f.name,
                        tweenType: patch.tweenType ?? f.tweenType,
                        acceleration: patch.acceleration ?? f.acceleration,
                      };
                    }
                    return f;
                  }),
                };
              }),
            }));
          }}
          onUpdateElement={handleUpdateElement}
          onConvertToSymbol={handleConvertToSymbol}
          onBreakApartSymbol={handleBreakApartSymbol}
          onPlaceLibraryItem={handlePlaceLibraryItem}
          onEnterSymbol={(symName) => {
            const resolved = resolveLibraryItem(project.library, symName);
            if (resolved?.kind === 'symbol') {
              setSymbolStack((s) => [...s, resolved.name]);
              setCurrentFrame(0);
              setSelectedElementId(null);
            }
          }}
          onCreateEmptySymbol={(name, itemType) => {
            mutateProject((prev) => {
              let uniqueName = name;
              let i = 2;
              while (prev.library[uniqueName]) uniqueName = `${name} ${i++}`;
              const newSym: FlaSymbolItem = {
                kind: 'symbol',
                name: uniqueName,
                itemType,
                timeline: {
                  name: uniqueName,
                  layers: [
                    {
                      id: nextId('layer'),
                      name: 'Layer 1',
                      color: '#4F80FF',
                      visible: true,
                      locked: false,
                      outline: false,
                      layerType: 'normal',
                      frames: [
                        {
                          index: 0,
                          duration: 1,
                          tweenType: 'none',
                          acceleration: 0,
                          elements: [],
                        },
                      ],
                    },
                  ],
                },
              };
              return { ...prev, library: { ...prev.library, [uniqueName]: newSym } };
            }, true);
          }}
          onImportBitmap={handleImportBitmap}
          onDeleteLibraryItem={(name) => {
            mutateProject((prev) => {
              const nextLib = { ...prev.library };
              delete nextLib[name];
              return { ...prev, library: nextLib };
            }, true);
          }}
          onOpenFramePicker={handleOpenFramePicker}
        />
      </div>

      <WelcomeModal
        isOpen={showWelcome}
        canDismiss={hasChosenInitialProject}
        onClose={() => setShowWelcome(false)}
        onOpenProject={openProject}
        recentProjects={recentProjects}
        onLoadRecent={handleLoadRecent}
      />

      <TestMovieModal
        isOpen={showTestMovie}
        project={project}
        renderQuality={renderQuality}
        onChangeRenderQuality={setRenderQuality}
        onClose={() => setShowTestMovie(false)}
        onExportWebm={handleExportWebm}
        onSaveFla={handleSaveFla}
        isExporting={isExporting}
      />

      <FramePickerModal
        isOpen={showFramePicker}
        instance={selectedSymbolInstance}
        symbol={pickerSymbolItem}
        library={project.library}
        onChangeSymbol={(symName) => setFramePickerSymbolName(symName)}
        onSelectFrame={(firstFrame, loopMode) => {
          if (!selectedSymbolInstance) return;
          handleUpdateElement(
            selectedSymbolInstance.id,
            (el) =>
              el.kind === 'symbol'
                ? { ...el, firstFrame, loop: loopMode ?? el.loop }
                : el,
            true
          );
        }}
        onChangeLoop={(loopMode) => {
          if (!selectedSymbolInstance) return;
          handleUpdateElement(
            selectedSymbolInstance.id,
            (el) => (el.kind === 'symbol' ? { ...el, loop: loopMode } : el),
            true
          );
        }}
        onPlacePose={handlePlaceSymbolPose}
        onEnterSymbol={(symName) => {
          const resolved = resolveLibraryItem(project.library, symName);
          if (resolved?.kind === 'symbol') {
            setSymbolStack((s) => [...s, resolved.name]);
            setCurrentFrame(0);
            setSelectedElementId(null);
          }
        }}
        onClose={() => setShowFramePicker(false)}
      />

      {isExporting && exportProgress && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 backdrop-blur-xs p-4">
          <div className="w-full max-w-md bg-[#18191C] border border-[#2E3138] rounded-xl shadow-2xl p-5">
            <div className="flex items-center gap-3 mb-3">
              <div className="w-9 h-9 rounded-lg bg-blue-600/20 border border-blue-500/40 flex items-center justify-center text-blue-400">
                <Loader2 className="w-5 h-5 animate-spin" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-semibold text-neutral-100">
                  Exporting WebM Video
                </div>
                <div className="text-xs text-neutral-400 font-mono-tabular">
                  Frame {exportProgress.current} of {exportProgress.total} (
                  {Math.round((exportProgress.current / Math.max(1, exportProgress.total)) * 100)}%)
                </div>
              </div>
            </div>
            <div className="w-full h-2 rounded-full bg-[#111214] overflow-hidden mb-4">
              <div
                className="h-full bg-blue-500 transition-all duration-100"
                style={{
                  width: `${Math.min(
                    100,
                    Math.round((exportProgress.current / Math.max(1, exportProgress.total)) * 100)
                  )}%`,
                }}
              />
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  exportCancelRef.current = true;
                }}
                className="px-3 py-1.5 rounded text-xs font-medium bg-[#252830] hover:bg-[#31353E] text-neutral-200 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {exportReady && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <div className="w-full max-w-2xl bg-[#18191C] border border-[#2E3138] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-5 py-3 bg-[#141517] border-b border-[#2B2E35] flex items-center justify-between">
              <div className="flex items-center gap-2.5 min-w-0">
                <Film className="w-4 h-4 text-emerald-400 shrink-0" />
                <span className="text-sm font-semibold text-neutral-100 truncate">
                  {exportReady.filename}
                </span>
                <span className="text-xs font-mono-tabular text-neutral-400 shrink-0">
                  {exportReady.frames} frames · {exportReady.durationSec.toFixed(1)}s ·{' '}
                  {(exportReady.blob.size / (1024 * 1024)).toFixed(2)} MB
                </span>
              </div>
              <button
                type="button"
                onClick={closeExportReady}
                className="p-1.5 rounded text-neutral-400 hover:text-white hover:bg-[#262930] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-[#0E0F11] p-4 flex items-center justify-center min-h-[220px] max-h-[55vh]">
              <video
                src={exportReady.url}
                controls
                autoPlay
                loop
                playsInline
                className="max-w-full max-h-[48vh] rounded border border-white/10 shadow-xl"
              />
            </div>

            <div className="px-5 py-3.5 bg-[#17181B] border-t border-[#2B2E35] flex items-center justify-between gap-3 flex-wrap">
              <span className="text-xs text-neutral-400">
                Download triggered automatically. Use the button if your browser held the download.
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleSaveWebmAs}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium bg-[#252830] hover:bg-[#2F333D] text-neutral-200 cursor-pointer"
                >
                  <FolderDown className="w-3.5 h-3.5" />
                  Save As...
                </button>
                <a
                  href={exportReady.url}
                  download={exportReady.filename}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download .WebM
                </a>
              </div>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div
          className={`fixed bottom-6 right-6 z-50 max-w-md px-4 py-3 rounded-lg border shadow-xl flex items-start gap-2.5 text-xs ${
            toast.kind === 'error'
              ? 'bg-red-950/95 border-red-700 text-red-100'
              : 'bg-[#1F242D] border-blue-500/50 text-neutral-100'
          }`}
        >
          {toast.kind === 'error' ? (
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
          )}
          <span className="flex-1 leading-relaxed">{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-neutral-400 hover:text-white shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
