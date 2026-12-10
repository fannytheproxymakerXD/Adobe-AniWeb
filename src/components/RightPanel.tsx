import React, { useEffect, useRef, useState } from 'react';
import {
  Box,
  Image as ImageIcon,
  Volume2,
  Plus,
  Trash2,
  Search,
  ArrowUpRight,
  Layers,
  Upload,
  Grid,
} from 'lucide-react';
import type {
  FlaElement,
  FlaLibraryItem,
  FlaProject,
  FlaSymbolItem,
  FlaTimeline,
} from '../types/fla';
import { renderSymbolThumbnail } from '../utils/canvasRenderer';
import { playSoundItem, stopAllAudio } from '../utils/audioEngine';
import { composeMatrix, decomposeMatrix } from '../utils/matrixMath';
import { evaluateLayerAtFrame, findFrameAt } from '../utils/timelineEngine';

interface RightPanelProps {
  project: FlaProject;
  activeTimeline: FlaTimeline;
  currentFrame: number;
  activeLayerId: string;
  selectedElementId: string | null;
  strokeWeight: number;
  onChangeStrokeWeight: (w: number) => void;
  onUpdateDocument: (patch: Partial<Pick<FlaProject, 'width' | 'height' | 'frameRate' | 'backgroundColor'>>) => void;
  onUpdateFrameMeta: (patch: { name?: string; tweenType?: 'none' | 'motion' | 'shape'; acceleration?: number }) => void;
  onUpdateElement: (elementId: string, updater: (el: FlaElement) => FlaElement, recordHistory?: boolean) => void;
  onConvertToSymbol: (elementId: string, symbolName: string, itemType: FlaSymbolItem['itemType']) => void;
  onBreakApartSymbol: (elementId: string) => void;
  onPlaceLibraryItem: (itemName: string) => void;
  onEnterSymbol: (symbolName: string) => void;
  onCreateEmptySymbol: (name: string, itemType: FlaSymbolItem['itemType']) => void;
  onImportBitmap: (file: File) => void;
  onDeleteLibraryItem: (name: string) => void;
  onOpenFramePicker: (symbolName?: string) => void;
}

const LibraryThumbnail: React.FC<{
  item: FlaLibraryItem;
  library: Record<string, FlaLibraryItem>;
}> = React.memo(({ item, library }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (item.kind === 'symbol' && canvasRef.current) {
      renderSymbolThumbnail(canvasRef.current, item, library, () => setTick((t) => t + 1));
    }
  }, [item, library, tick]);

  if (item.kind === 'bitmap') {
    return (
      <img
        src={item.dataUrl}
        alt={item.name}
        referrerPolicy="no-referrer"
        className="max-w-full max-h-full object-contain"
      />
    );
  }
  if (item.kind === 'sound') {
    return <Volume2 className="w-8 h-8 text-emerald-400" />;
  }
  return <canvas ref={canvasRef} width={160} height={110} className="w-full h-full object-contain" />;
});

export const RightPanel: React.FC<RightPanelProps> = ({
  project,
  activeTimeline,
  currentFrame,
  activeLayerId,
  selectedElementId,
  strokeWeight,
  onChangeStrokeWeight,
  onUpdateDocument,
  onUpdateFrameMeta,
  onUpdateElement,
  onConvertToSymbol,
  onBreakApartSymbol,
  onPlaceLibraryItem,
  onEnterSymbol,
  onCreateEmptySymbol,
  onImportBitmap,
  onDeleteLibraryItem,
  onOpenFramePicker,
}) => {
  const [tab, setTab] = useState<'properties' | 'library'>('properties');
  const [libSearch, setLibSearch] = useState('');
  const [selectedLibName, setSelectedLibName] = useState<string | null>(null);
  const [showConvertModal, setShowConvertModal] = useState(false);
  const [newSymName, setNewSymName] = useState('Symbol 1');
  const [newSymType, setNewSymType] = useState<FlaSymbolItem['itemType']>('graphic');
  const [showAllWarnings, setShowAllWarnings] = useState(false);
  const imgInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const mainScene = project.scenes[project.currentSceneIndex] || project.scenes[0];
    const hasStageElements =
      mainScene?.layers.some((l) => l.frames.some((f) => f.elements.length > 0)) ?? false;
    const hasLibraryItems = Object.keys(project.library).length > 0;
    if (!hasStageElements && hasLibraryItems) {
      setTab('library');
    }
  }, [project.id]);

  // Locate selected element
  let selectedElement: FlaElement | null = null;
  if (selectedElementId) {
    for (const l of activeTimeline.layers) {
      const ev = evaluateLayerAtFrame(l, currentFrame);
      const found = ev.elements.find((e) => e.id === selectedElementId);
      if (found) {
        selectedElement = found;
        break;
      }
    }
  }

  const activeLayer = activeTimeline.layers.find((l) => l.id === activeLayerId);
  const activeFrameInfo = activeLayer ? findFrameAt(activeLayer, currentFrame) : { keyframe: null };
  const activeKeyframe = activeFrameInfo.keyframe;

  const libItems = Object.values(project.library).filter((item) =>
    item.name.toLowerCase().includes(libSearch.toLowerCase())
  );
  const activeLibItem =
    (selectedLibName && project.library[selectedLibName]) || libItems[0] || null;

  const decomposed = selectedElement ? decomposeMatrix(selectedElement.matrix) : null;

  const updateSelectedTransform = (patch: Partial<{ tx: number; ty: number; scaleX: number; scaleY: number; rotationDeg: number }>) => {
    if (!selectedElement || !decomposed) return;
    onUpdateElement(
      selectedElement.id,
      (el) => ({
        ...el,
        matrix: composeMatrix(
          patch.tx ?? decomposed.tx,
          patch.ty ?? decomposed.ty,
          patch.scaleX ?? decomposed.scaleX,
          patch.scaleY ?? decomposed.scaleY,
          patch.rotationDeg ?? decomposed.rotationDeg,
          decomposed.skewXDeg
        ),
      }),
      true
    );
  };

  return (
    <aside className="w-72 bg-[#1A1B1F] border-l border-[#2B2E35] flex flex-col select-none shrink-0 z-20">
      {/* Segmented Tabs */}
      <div className="h-9 px-2 bg-[#17181B] border-b border-[#2B2E35] flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={() => setTab('properties')}
          className={`flex-1 py-1 text-xs font-semibold rounded transition-colors cursor-pointer whitespace-nowrap ${
            tab === 'properties'
              ? 'bg-[#282B33] text-white'
              : 'text-neutral-400 hover:text-neutral-200'
          }`}
        >
          Properties
        </button>
        <button
          type="button"
          onClick={() => setTab('library')}
          className={`flex-1 py-1 text-xs font-semibold rounded transition-colors cursor-pointer whitespace-nowrap ${
            tab === 'library'
              ? 'bg-[#282B33] text-white'
              : 'text-neutral-400 hover:text-neutral-200'
          }`}
        >
          Library ({Object.keys(project.library).length})
        </button>
      </div>

      {tab === 'properties' ? (
        <div className="flex-1 overflow-y-auto p-3.5 flex flex-col gap-5 text-xs">
          {/* Selected Element Inspector */}
          {selectedElement && decomposed ? (
            <>
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-neutral-100 capitalize">
                    {selectedElement.kind === 'symbol'
                      ? `${selectedElement.symbolType} Instance`
                      : selectedElement.kind === 'shape'
                      ? 'Vector Shape'
                      : selectedElement.kind === 'text'
                      ? 'Text Object'
                      : 'Bitmap Instance'}
                  </span>
                  {selectedElement.kind !== 'symbol' && (
                    <button
                      type="button"
                      onClick={() => {
                        const count = Object.keys(project.library).length + 1;
                        setNewSymName(`Symbol ${count}`);
                        setShowConvertModal(true);
                      }}
                      className="text-[11px] font-medium text-blue-400 hover:text-blue-300 cursor-pointer whitespace-nowrap"
                    >
                      Convert to Symbol
                    </button>
                  )}
                </div>

                {/* Position & Transform */}
                <div className="grid grid-cols-2 gap-2">
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-neutral-400">X</span>
                    <input
                      type="number"
                      value={Math.round(decomposed.tx * 10) / 10}
                      onChange={(e) => updateSelectedTransform({ tx: Number(e.target.value) })}
                      className="px-2 py-1 rounded bg-[#141517] border border-[#32363F] font-mono-tabular text-neutral-100 focus:outline-none focus:border-blue-500"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-neutral-400">Y</span>
                    <input
                      type="number"
                      value={Math.round(decomposed.ty * 10) / 10}
                      onChange={(e) => updateSelectedTransform({ ty: Number(e.target.value) })}
                      className="px-2 py-1 rounded bg-[#141517] border border-[#32363F] font-mono-tabular text-neutral-100 focus:outline-none focus:border-blue-500"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-neutral-400">Scale X (%)</span>
                    <input
                      type="number"
                      value={Math.round(decomposed.scaleX * 100)}
                      onChange={(e) => updateSelectedTransform({ scaleX: Number(e.target.value) / 100 })}
                      className="px-2 py-1 rounded bg-[#141517] border border-[#32363F] font-mono-tabular text-neutral-100 focus:outline-none focus:border-blue-500"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-neutral-400">Scale Y (%)</span>
                    <input
                      type="number"
                      value={Math.round(decomposed.scaleY * 100)}
                      onChange={(e) => updateSelectedTransform({ scaleY: Number(e.target.value) / 100 })}
                      className="px-2 py-1 rounded bg-[#141517] border border-[#32363F] font-mono-tabular text-neutral-100 focus:outline-none focus:border-blue-500"
                    />
                  </label>
                  <label className="flex flex-col gap-1 col-span-2">
                    <span className="text-[11px] text-neutral-400">Rotation (deg)</span>
                    <input
                      type="number"
                      value={Math.round(decomposed.rotationDeg * 10) / 10}
                      onChange={(e) => updateSelectedTransform({ rotationDeg: Number(e.target.value) })}
                      className="px-2 py-1 rounded bg-[#141517] border border-[#32363F] font-mono-tabular text-neutral-100 focus:outline-none focus:border-blue-500"
                    />
                  </label>
                </div>

                {/* Symbol Specific */}
                {selectedElement.kind === 'symbol' && (
                  <div className="flex flex-col gap-2.5 pt-2 border-t border-[#2B2E35]">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-neutral-400">Library Item</span>
                      <span className="font-medium text-neutral-100 truncate max-w-[140px]">
                        {selectedElement.libraryItemName}
                      </span>
                    </div>

                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-neutral-400">Looping</span>
                      <select
                        value={selectedElement.loop}
                        onChange={(e) =>
                          onUpdateElement(
                            selectedElement!.id,
                            (el) =>
                              el.kind === 'symbol'
                                ? { ...el, loop: e.target.value as 'loop' | 'play once' | 'single frame' }
                                : el,
                            true
                          )
                        }
                        className="px-2 py-1.5 rounded bg-[#141517] border border-[#32363F] text-neutral-100 focus:outline-none"
                      >
                        <option value="loop">Loop</option>
                        <option value="play once">Play Once</option>
                        <option value="single frame">Single Frame</option>
                      </select>
                    </label>

                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-neutral-400">First Frame</span>
                        <input
                          type="number"
                          min={0}
                          value={selectedElement.firstFrame + 1}
                          onChange={(e) =>
                            onUpdateElement(
                              selectedElement!.id,
                              (el) =>
                                el.kind === 'symbol'
                                  ? { ...el, firstFrame: Math.max(0, Number(e.target.value) - 1) }
                                  : el,
                              true
                            )
                          }
                          className="px-2 py-1 rounded bg-[#141517] border border-[#32363F] font-mono-tabular text-neutral-100 focus:outline-none"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-neutral-400">Alpha (%)</span>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={Math.round(selectedElement.alphaMultiplier * 100)}
                          onChange={(e) =>
                            onUpdateElement(
                              selectedElement!.id,
                              (el) =>
                                el.kind === 'symbol'
                                  ? {
                                      ...el,
                                      alphaMultiplier: Math.max(0, Math.min(1, Number(e.target.value) / 100)),
                                    }
                                  : el,
                              true
                            )
                          }
                          className="px-2 py-1 rounded bg-[#141517] border border-[#32363F] font-mono-tabular text-neutral-100 focus:outline-none"
                        />
                      </label>
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        onOpenFramePicker(
                          selectedElement!.kind === 'symbol' ? selectedElement!.libraryItemName : undefined
                        )
                      }
                      className="w-full py-1.5 px-2.5 rounded bg-[#252830] hover:bg-[#31353E] border border-[#353944] text-neutral-100 font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Grid className="w-3.5 h-3.5 text-blue-400" />
                      Frame Picker
                    </button>

                    <div className="flex gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() => onEnterSymbol(selectedElement!.kind === 'symbol' ? selectedElement!.libraryItemName : '')}
                        className="flex-1 py-1.5 rounded bg-blue-600/20 hover:bg-blue-600/35 border border-blue-500/40 text-blue-300 font-medium cursor-pointer"
                      >
                        Edit Symbol
                      </button>
                      <button
                        type="button"
                        onClick={() => onBreakApartSymbol(selectedElement!.id)}
                        className="flex-1 py-1.5 rounded bg-[#262930] hover:bg-[#31353E] border border-[#353944] text-neutral-200 font-medium cursor-pointer"
                      >
                        Break Apart
                      </button>
                    </div>
                  </div>
                )}

                {/* Shape Fill & Stroke */}
                {selectedElement.kind === 'shape' && (
                  <div className="flex flex-col gap-2.5 pt-2 border-t border-[#2B2E35]">
                    {selectedElement.fills[0]?.type === 'solid' && (
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] text-neutral-400">Fill Color</span>
                        <input
                          type="color"
                          value={selectedElement.fills[0].color}
                          onChange={(e) =>
                            onUpdateElement(
                              selectedElement!.id,
                              (el) => {
                                if (el.kind !== 'shape') return el;
                                return {
                                  ...el,
                                  fills: el.fills.map((f, idx) =>
                                    idx === 0 && f.type === 'solid' ? { ...f, color: e.target.value } : f
                                  ),
                                };
                              },
                              true
                            )
                          }
                          className="w-8 h-6 rounded bg-[#141517] border border-[#32363F] cursor-pointer"
                        />
                      </div>
                    )}
                    {selectedElement.strokes[0] && (
                      <>
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] text-neutral-400">Stroke Color</span>
                          <input
                            type="color"
                            value={selectedElement.strokes[0].color}
                            onChange={(e) =>
                              onUpdateElement(
                                selectedElement!.id,
                                (el) => {
                                  if (el.kind !== 'shape') return el;
                                  return {
                                    ...el,
                                    strokes: el.strokes.map((s, idx) =>
                                      idx === 0 ? { ...s, color: e.target.value } : s
                                    ),
                                  };
                                },
                                true
                              )
                            }
                            className="w-8 h-6 rounded bg-[#141517] border border-[#32363F] cursor-pointer"
                          />
                        </div>
                        <label className="flex flex-col gap-1">
                          <span className="text-[11px] text-neutral-400">
                            Stroke Width ({selectedElement.strokes[0].weight}px)
                          </span>
                          <input
                            type="range"
                            min={1}
                            max={30}
                            value={selectedElement.strokes[0].weight}
                            onChange={(e) =>
                              onUpdateElement(
                                selectedElement!.id,
                                (el) => {
                                  if (el.kind !== 'shape') return el;
                                  return {
                                    ...el,
                                    strokes: el.strokes.map((s, idx) =>
                                      idx === 0 ? { ...s, weight: Number(e.target.value) } : s
                                    ),
                                  };
                                },
                                true
                              )
                            }
                            className="accent-blue-500"
                          />
                        </label>
                      </>
                    )}
                  </div>
                )}

                {/* Text Specific */}
                {selectedElement.kind === 'text' && (
                  <div className="flex flex-col gap-2.5 pt-2 border-t border-[#2B2E35]">
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-neutral-400">Text Content</span>
                      <textarea
                        rows={2}
                        value={selectedElement.text}
                        onChange={(e) =>
                          onUpdateElement(
                            selectedElement!.id,
                            (el) => (el.kind === 'text' ? { ...el, text: e.target.value } : el),
                            true
                          )
                        }
                        className="px-2 py-1.5 rounded bg-[#141517] border border-[#32363F] text-neutral-100 focus:outline-none focus:border-blue-500"
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-neutral-400">Font Size</span>
                        <input
                          type="number"
                          min={8}
                          max={200}
                          value={selectedElement.fontSize}
                          onChange={(e) =>
                            onUpdateElement(
                              selectedElement!.id,
                              (el) =>
                                el.kind === 'text'
                                  ? { ...el, fontSize: Math.max(8, Number(e.target.value)) }
                                  : el,
                              true
                            )
                          }
                          className="px-2 py-1 rounded bg-[#141517] border border-[#32363F] font-mono-tabular text-neutral-100 focus:outline-none"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-neutral-400">Color</span>
                        <input
                          type="color"
                          value={selectedElement.color}
                          onChange={(e) =>
                            onUpdateElement(
                              selectedElement!.id,
                              (el) => (el.kind === 'text' ? { ...el, color: e.target.value } : el),
                              true
                            )
                          }
                          className="w-full h-7 rounded bg-[#141517] border border-[#32363F] cursor-pointer"
                        />
                      </label>
                    </div>
                  </div>
                )}
              </div>
              <div className="h-px bg-[#2B2E35]" />
            </>
          ) : (
            <div className="flex flex-col gap-2.5">
              <span className="font-semibold text-neutral-200">Tool &amp; Brush Options</span>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-neutral-400">
                  Stroke / Brush Size ({strokeWeight} px)
                </span>
                <input
                  type="range"
                  min={1}
                  max={32}
                  value={strokeWeight}
                  onChange={(e) => onChangeStrokeWeight(Number(e.target.value))}
                  className="accent-blue-500"
                />
              </label>
              <button
                type="button"
                onClick={() => onOpenFramePicker()}
                className="w-full py-1.5 px-2.5 rounded bg-[#252830] hover:bg-[#31353E] border border-[#353944] text-neutral-100 font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Grid className="w-3.5 h-3.5 text-blue-400" />
                Open Frame Picker
              </button>
            </div>
          )}

          {/* Active Frame & Tween Inspector */}
          {activeKeyframe && (
            <div className="flex flex-col gap-2.5 pt-1">
              <span className="font-semibold text-neutral-200">
                Frame {activeKeyframe.index + 1} Properties
              </span>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-neutral-400">Frame Label</span>
                <input
                  type="text"
                  value={activeKeyframe.name || ''}
                  placeholder="Optional label"
                  onChange={(e) => onUpdateFrameMeta({ name: e.target.value })}
                  className="px-2 py-1 rounded bg-[#141517] border border-[#32363F] text-neutral-100 focus:outline-none focus:border-blue-500"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-neutral-400">Tweening</span>
                <select
                  value={activeKeyframe.tweenType}
                  onChange={(e) =>
                    onUpdateFrameMeta({
                      tweenType: e.target.value as 'none' | 'motion' | 'shape',
                    })
                  }
                  className="px-2 py-1.5 rounded bg-[#141517] border border-[#32363F] text-neutral-100 focus:outline-none"
                >
                  <option value="none">None</option>
                  <option value="motion">Classic Tween</option>
                  <option value="shape">Shape Tween</option>
                </select>
              </label>
              {activeKeyframe.tweenType !== 'none' && (
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-neutral-400 font-mono-tabular">
                    Ease ({activeKeyframe.acceleration > 0 ? `+${activeKeyframe.acceleration} Out` : activeKeyframe.acceleration < 0 ? `${activeKeyframe.acceleration} In` : '0 Linear'})
                  </span>
                  <input
                    type="range"
                    min={-100}
                    max={100}
                    step={5}
                    value={activeKeyframe.acceleration}
                    onChange={(e) => onUpdateFrameMeta({ acceleration: Number(e.target.value) })}
                    className="accent-blue-500"
                  />
                </label>
              )}
            </div>
          )}

          <div className="h-px bg-[#2B2E35]" />

          {/* Document Settings */}
          <div className="flex flex-col gap-2.5">
            <span className="font-semibold text-neutral-200">Document Settings</span>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-neutral-400">Width (px)</span>
                <input
                  type="number"
                  min={64}
                  max={4096}
                  value={project.width}
                  onChange={(e) => onUpdateDocument({ width: Math.max(64, Number(e.target.value) || 1280) })}
                  className="px-2 py-1 rounded bg-[#141517] border border-[#32363F] font-mono-tabular text-neutral-100 focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-neutral-400">Height (px)</span>
                <input
                  type="number"
                  min={64}
                  max={4096}
                  value={project.height}
                  onChange={(e) => onUpdateDocument({ height: Math.max(64, Number(e.target.value) || 720) })}
                  className="px-2 py-1 rounded bg-[#141517] border border-[#32363F] font-mono-tabular text-neutral-100 focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-neutral-400">FPS</span>
                <input
                  type="number"
                  min={1}
                  max={120}
                  value={project.frameRate}
                  onChange={(e) => onUpdateDocument({ frameRate: Math.max(1, Math.min(120, Number(e.target.value) || 24)) })}
                  className="px-2 py-1 rounded bg-[#141517] border border-[#32363F] font-mono-tabular text-neutral-100 focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-neutral-400">Stage Color</span>
                <input
                  type="color"
                  value={project.backgroundColor}
                  onChange={(e) => onUpdateDocument({ backgroundColor: e.target.value })}
                  className="w-full h-7 rounded bg-[#141517] border border-[#32363F] cursor-pointer"
                />
              </label>
            </div>
            {project.parseWarnings && project.parseWarnings.length > 0 && (
              <div className="mt-1 p-2.5 rounded bg-amber-950/35 border border-amber-800/50 text-[11px] text-amber-300 flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate">{project.parseWarnings[0]}</span>
                  {project.parseWarnings.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setShowAllWarnings((v) => !v)}
                      className="text-amber-200 underline shrink-0 cursor-pointer"
                    >
                      {showAllWarnings ? 'Hide' : `+${project.parseWarnings.length - 1} more`}
                    </button>
                  )}
                </div>
                {showAllWarnings && (
                  <ul className="mt-1 pt-1 border-t border-amber-800/40 flex flex-col gap-0.5 max-h-32 overflow-y-auto text-[10px] text-amber-200/90">
                    {project.parseWarnings.slice(1).map((w, idx) => (
                      <li key={idx} className="break-all">
                        {w}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Library Tab */
        <div className="flex-1 flex flex-col min-h-0">
          {/* Library Actions & Search */}
          <div className="p-2.5 border-b border-[#2B2E35] flex flex-col gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={libSearch}
                onChange={(e) => setLibSearch(e.target.value)}
                placeholder="Search library..."
                className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded bg-[#141517] border border-[#32363F] text-neutral-100 focus:outline-none focus:border-blue-500"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const n = `Symbol ${Object.keys(project.library).length + 1}`;
                  onCreateEmptySymbol(n, 'graphic');
                  setSelectedLibName(n);
                }}
                className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 rounded text-[11px] font-medium bg-[#252830] hover:bg-[#2F333D] text-neutral-200 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                New Symbol
              </button>
              <button
                type="button"
                onClick={() => imgInputRef.current?.click()}
                className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 rounded text-[11px] font-medium bg-[#252830] hover:bg-[#2F333D] text-neutral-200 cursor-pointer"
              >
                <Upload className="w-3 h-3" />
                Import Image
              </button>
              <input
                ref={imgInputRef}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) onImportBitmap(f);
                  e.target.value = '';
                }}
              />
            </div>
          </div>

          {/* Preview Box */}
          {activeLibItem && (
            <div className="p-2.5 border-b border-[#2B2E35] bg-[#151619] flex flex-col gap-2 shrink-0">
              <div className="h-28 rounded bg-[#222429] border border-[#2C2F37] flex items-center justify-center overflow-hidden p-2">
                <LibraryThumbnail item={activeLibItem} library={project.library} />
              </div>
              <div className="flex items-center gap-1.5">
                {activeLibItem.kind !== 'sound' ? (
                  <button
                    type="button"
                    onClick={() => onPlaceLibraryItem(activeLibItem.name)}
                    className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 rounded text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
                  >
                    <ArrowUpRight className="w-3.5 h-3.5" />
                    Place on Stage
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        stopAllAudio();
                        playSoundItem(activeLibItem);
                      }}
                      disabled={!activeLibItem.dataUrl}
                      className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 rounded text-xs font-medium bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white cursor-pointer"
                    >
                      <Volume2 className="w-3.5 h-3.5" />
                      {activeLibItem.dataUrl ? 'Play Sound' : 'No Audio Data'}
                    </button>
                    <button
                      type="button"
                      onClick={() => stopAllAudio()}
                      className="px-2.5 py-1.5 rounded text-xs font-medium bg-[#252830] hover:bg-[#31353E] text-neutral-200 cursor-pointer"
                    >
                      Stop
                    </button>
                  </>
                )}
                {activeLibItem.kind === 'symbol' && (
                  <>
                    <button
                      type="button"
                      onClick={() => onOpenFramePicker(activeLibItem.name)}
                      title="Open Frame Picker for this symbol"
                      className="px-2.5 py-1.5 rounded text-xs font-medium bg-[#252830] hover:bg-[#31353E] text-blue-300 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Grid className="w-3 h-3" />
                      Frames
                    </button>
                    <button
                      type="button"
                      onClick={() => onEnterSymbol(activeLibItem.name)}
                      className="px-2.5 py-1.5 rounded text-xs font-medium bg-[#252830] hover:bg-[#31353E] text-neutral-200 cursor-pointer"
                    >
                      Edit
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Library List */}
          <div className="flex-1 overflow-y-auto divide-y divide-[#23252C]">
            {libItems.length === 0 ? (
              <div className="p-6 text-center text-xs text-neutral-500">
                <Layers className="w-6 h-6 mx-auto mb-2 opacity-40" />
                No symbols or bitmaps yet. Draw on stage and click Convert to Symbol, or load a .fla file.
              </div>
            ) : (
              libItems.map((item) => {
                const isSel = activeLibItem?.name === item.name;
                return (
                  <div
                    key={item.name}
                    onClick={() => setSelectedLibName(item.name)}
                    onDoubleClick={() => item.kind === 'symbol' && onEnterSymbol(item.name)}
                    className={`px-3 py-2 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                      isSel ? 'bg-[#283347] text-white' : 'hover:bg-[#22242A] text-neutral-300'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {item.kind === 'symbol' && <Box className="w-3.5 h-3.5 text-blue-400 shrink-0" />}
                      {item.kind === 'bitmap' && <ImageIcon className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
                      {item.kind === 'sound' && <Volume2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
                      <div className="min-w-0">
                        <div className="text-xs font-medium truncate">{item.name}</div>
                        <div className="text-[10px] text-neutral-400 capitalize">
                          {item.kind === 'symbol' ? item.itemType : item.kind}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteLibraryItem(item.name);
                      }}
                      title="Delete from Library"
                      className="p-1 rounded text-neutral-500 hover:text-red-400 hover:bg-white/5 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Convert to Symbol Modal */}
      {showConvertModal && selectedElement && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-sm bg-[#1C1D21] border border-[#2E3138] rounded-lg p-5 shadow-2xl">
            <h3 className="text-sm font-semibold text-neutral-100 mb-3">
              Convert to Symbol
            </h3>
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-xs text-neutral-400">Name</span>
                <input
                  autoFocus
                  type="text"
                  value={newSymName}
                  onChange={(e) => setNewSymName(e.target.value)}
                  className="px-3 py-1.5 text-xs rounded bg-[#141517] border border-[#32363F] text-white focus:outline-none focus:border-blue-500"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs text-neutral-400">Type</span>
                <select
                  value={newSymType}
                  onChange={(e) => setNewSymType(e.target.value as FlaSymbolItem['itemType'])}
                  className="px-3 py-1.5 text-xs rounded bg-[#141517] border border-[#32363F] text-white focus:outline-none"
                >
                  <option value="graphic">Graphic</option>
                  <option value="movie clip">Movie Clip</option>
                  <option value="button">Button</option>
                </select>
              </label>
            </div>
            <div className="flex justify-end gap-2 mt-5">
              <button
                type="button"
                onClick={() => setShowConvertModal(false)}
                className="px-3 py-1.5 text-xs rounded text-neutral-300 hover:bg-[#2A2D34] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  onConvertToSymbol(selectedElement!.id, newSymName.trim() || 'Symbol', newSymType);
                  setShowConvertModal(false);
                }}
                className="px-4 py-1.5 text-xs font-semibold rounded bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
              >
                Convert
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
