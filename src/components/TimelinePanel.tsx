import React, { useMemo, useRef, useState } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  ChevronLeft,
  ChevronRight,
  Repeat,
  Eye,
  EyeOff,
  Lock,
  Unlock,
  Plus,
  Trash2,
  Layers,
  Diamond,
  Circle,
  Square,
  ArrowRight,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { FlaLayer, FlaTimeline } from '../types/fla';
import { getTimelineTotalFrames } from '../utils/timelineEngine';

interface TimelinePanelProps {
  timeline: FlaTimeline;
  frameRate: number;
  currentFrame: number;
  activeLayerId: string;
  isPlaying: boolean;
  loopPlayback: boolean;
  onionSkin: boolean;
  isMuted: boolean;
  onSelectFrame: (frameIndex: number, layerId?: string) => void;
  onSelectLayer: (layerId: string) => void;
  onTogglePlay: () => void;
  onToggleLoop: () => void;
  onToggleOnionSkin: () => void;
  onToggleMute: () => void;
  onInsertFrame: () => void;
  onRemoveFrame: () => void;
  onInsertKeyframe: () => void;
  onInsertBlankKeyframe: () => void;
  onClearKeyframe: () => void;
  onSetTween: (tween: 'none' | 'motion' | 'shape') => void;
  onAddLayer: (type?: FlaLayer['layerType']) => void;
  onDeleteLayer: (layerId: string) => void;
  onToggleLayerProp: (layerId: string, prop: 'visible' | 'locked' | 'outline') => void;
  onRenameLayer: (layerId: string, name: string) => void;
  onReorderLayer: (fromIdx: number, toIdx: number) => void;
}

const CELL_WIDTH = 16;

export const TimelinePanel: React.FC<TimelinePanelProps> = React.memo(({
  timeline,
  frameRate,
  currentFrame,
  activeLayerId,
  isPlaying,
  loopPlayback,
  onionSkin,
  isMuted,
  onSelectFrame,
  onSelectLayer,
  onTogglePlay,
  onToggleLoop,
  onToggleOnionSkin,
  onToggleMute,
  onInsertFrame,
  onRemoveFrame,
  onInsertKeyframe,
  onInsertBlankKeyframe,
  onClearKeyframe,
  onSetTween,
  onAddLayer,
  onDeleteLayer,
  onToggleLayerProp,
  onRenameLayer,
  onReorderLayer,
}) => {
  const totalContentFrames = getTimelineTotalFrames(timeline);
  const displayFrameCount = Math.max(80, totalContentFrames + 24, currentFrame + 16);
  const [editingLayerId, setEditingLayerId] = useState<string | null>(null);
  const [layerDraft, setLayerDraft] = useState('');
  const [dragLayerIdx, setDragLayerIdx] = useState<number | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  const handleRulerPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const updateFromClientX = (clientX: number) => {
      const x = clientX - rect.left;
      const frame = Math.max(0, Math.floor(x / CELL_WIDTH));
      onSelectFrame(frame);
    };
    updateFromClientX(e.clientX);

    const onMove = (ev: PointerEvent) => updateFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const majorTicks = useMemo(() => {
    const ticks: Array<{ idx: number; label: number }> = [{ idx: 0, label: 1 }];
    for (let i = 4; i < displayFrameCount; i += 5) {
      ticks.push({ idx: i, label: i + 1 });
    }
    return ticks;
  }, [displayFrameCount]);

  const currentSeconds = (currentFrame / Math.max(1, frameRate)).toFixed(2);

  return (
    <section className="h-64 bg-[#1A1B1F] border-t border-[#2B2E35] flex flex-col select-none shrink-0 z-20">
      {/* Timeline Controls Header */}
      <div className="h-10 px-3 bg-[#17181B] border-b border-[#2B2E35] flex items-center justify-between gap-4 overflow-x-auto">
        {/* Left: Layer tools & Frame Readout */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onAddLayer('normal')}
            title="New Layer"
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-neutral-300 hover:text-white hover:bg-[#262930] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Layer
          </button>
          <button
            type="button"
            onClick={() => onAddLayer('mask')}
            title="New Mask Layer"
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-neutral-400 hover:text-white hover:bg-[#262930] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5" />
            Mask
          </button>
          <button
            type="button"
            onClick={() => onDeleteLayer(activeLayerId)}
            disabled={timeline.layers.length <= 1}
            title="Delete Active Layer"
            className="p-1.5 rounded text-neutral-400 hover:text-red-400 hover:bg-[#262930] disabled:opacity-30 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>

          <div className="h-4 w-px bg-[#2E3138] mx-1" />

          <span className="text-xs font-mono-tabular text-neutral-200 whitespace-nowrap shrink-0">
            Frame {currentFrame + 1}
            <span className="text-neutral-500"> / {totalContentFrames}</span>
            <span className="text-neutral-500 ml-2">{currentSeconds}s · {frameRate} fps</span>
          </span>
        </div>

        {/* Center: Playback Transport */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onSelectFrame(0)}
            title="First Frame"
            className="p-1.5 rounded text-neutral-300 hover:text-white hover:bg-[#262930] cursor-pointer"
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onSelectFrame(Math.max(0, currentFrame - 1))}
            title="Previous Frame (,)"
            className="p-1.5 rounded text-neutral-300 hover:text-white hover:bg-[#262930] cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onTogglePlay}
            title={isPlaying ? 'Pause (Enter)' : 'Play (Enter)'}
            className={`px-3 py-1 rounded flex items-center gap-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              isPlaying
                ? 'bg-amber-500 text-neutral-950 hover:bg-amber-400'
                : 'bg-blue-600 text-white hover:bg-blue-500'
            }`}
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
            {isPlaying ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            onClick={() => onSelectFrame(currentFrame + 1)}
            title="Next Frame (.)"
            className="p-1.5 rounded text-neutral-300 hover:text-white hover:bg-[#262930] cursor-pointer"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onSelectFrame(Math.max(0, totalContentFrames - 1))}
            title="Last Frame"
            className="p-1.5 rounded text-neutral-300 hover:text-white hover:bg-[#262930] cursor-pointer"
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onToggleLoop}
            title="Loop Playback"
            className={`p-1.5 rounded transition-colors cursor-pointer ${
              loopPlayback ? 'bg-blue-600/25 text-blue-400' : 'text-neutral-400 hover:text-white hover:bg-[#262930]'
            }`}
          >
            <Repeat className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onToggleOnionSkin}
            title="Onion Skin"
            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              onionSkin ? 'bg-blue-600/25 text-blue-300' : 'text-neutral-400 hover:text-white hover:bg-[#262930]'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            Onion
          </button>
          <button
            type="button"
            onClick={onToggleMute}
            title={isMuted ? 'Unmute Audio' : 'Mute Audio'}
            className={`p-1.5 rounded transition-colors cursor-pointer ${
              isMuted ? 'bg-red-600/20 text-red-400' : 'text-neutral-400 hover:text-white hover:bg-[#262930]'
            }`}
          >
            {isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>
        </div>

        {/* Right: Keyframe & Tween Editing */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onInsertFrame}
            title="Insert Frame (F5)"
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-neutral-300 hover:text-white hover:bg-[#262930] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Square className="w-3 h-3" />
            + Frame
          </button>
          <button
            type="button"
            onClick={onInsertKeyframe}
            title="Insert Keyframe (F6)"
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-neutral-300 hover:text-white hover:bg-[#262930] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Circle className="w-3 h-3 fill-current" />
            Keyframe
          </button>
          <button
            type="button"
            onClick={onInsertBlankKeyframe}
            title="Insert Blank Keyframe (F7)"
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-neutral-300 hover:text-white hover:bg-[#262930] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Circle className="w-3 h-3" />
            Blank KF
          </button>
          <button
            type="button"
            onClick={onRemoveFrame}
            title="Remove Frame (Shift+F5)"
            className="px-2 py-1 rounded text-xs font-medium text-neutral-400 hover:text-white hover:bg-[#262930] whitespace-nowrap shrink-0 cursor-pointer"
          >
            - Frame
          </button>
          <button
            type="button"
            onClick={onClearKeyframe}
            title="Clear Keyframe"
            className="px-2 py-1 rounded text-xs font-medium text-neutral-400 hover:text-white hover:bg-[#262930] whitespace-nowrap shrink-0 cursor-pointer"
          >
            Clear KF
          </button>

          <div className="h-4 w-px bg-[#2E3138] mx-1" />

          <button
            type="button"
            onClick={() => onSetTween('motion')}
            title="Create Classic Tween on active keyframe"
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-indigo-300 hover:bg-indigo-600/25 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowRight className="w-3.5 h-3.5" />
            Classic Tween
          </button>
          <button
            type="button"
            onClick={() => onSetTween('shape')}
            title="Create Shape Tween on active keyframe"
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-emerald-300 hover:bg-emerald-600/25 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Shape Tween
          </button>
          <button
            type="button"
            onClick={() => onSetTween('none')}
            title="Remove Tween"
            className="px-2 py-1 rounded text-xs font-medium text-neutral-400 hover:text-white hover:bg-[#262930] whitespace-nowrap shrink-0 cursor-pointer"
          >
            No Tween
          </button>
        </div>
      </div>

      {/* Main Split: Layers Column + Frame Grid */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left: Layers List */}
        <div className="w-60 border-r border-[#2B2E35] flex flex-col shrink-0 bg-[#1B1C20]">
          {/* Header aligned with Frame Ruler */}
          <div className="h-7 px-3 border-b border-[#2B2E35] flex items-center justify-between text-[11px] font-medium text-neutral-400 shrink-0">
            <span>Layers</span>
            <div className="flex items-center gap-3 pr-0.5">
              <Eye className="w-3 h-3" />
              <Lock className="w-3 h-3" />
              <Square className="w-3 h-3" />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto">
            {timeline.layers.map((layer, layerIdx) => {
              const isSelected = layer.id === activeLayerId;
              return (
                <div
                  key={layer.id}
                  draggable
                  onDragStart={() => setDragLayerIdx(layerIdx)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (dragLayerIdx !== null && dragLayerIdx !== layerIdx) {
                      onReorderLayer(dragLayerIdx, layerIdx);
                    }
                    setDragLayerIdx(null);
                  }}
                  onClick={() => onSelectLayer(layer.id)}
                  className={`h-8 px-2.5 border-b border-[#25282F] flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-[#283347] text-white'
                      : 'hover:bg-[#22242A] text-neutral-300'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span
                      className="w-2 h-2 rounded-xs shrink-0"
                      style={{ backgroundColor: layer.color }}
                    />
                    {layer.layerType === 'mask' && (
                      <Diamond className="w-3 h-3 text-amber-400 shrink-0" />
                    )}
                    {editingLayerId === layer.id ? (
                      <input
                        autoFocus
                        value={layerDraft}
                        onChange={(e) => setLayerDraft(e.target.value)}
                        onBlur={() => {
                          if (layerDraft.trim()) onRenameLayer(layer.id, layerDraft.trim());
                          setEditingLayerId(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            if (layerDraft.trim()) onRenameLayer(layer.id, layerDraft.trim());
                            setEditingLayerId(null);
                          }
                          if (e.key === 'Escape') setEditingLayerId(null);
                        }}
                        className="w-full px-1 py-0.5 text-xs bg-[#111214] border border-blue-500 rounded text-white focus:outline-none"
                      />
                    ) : (
                      <span
                        onDoubleClick={() => {
                          setLayerDraft(layer.name);
                          setEditingLayerId(layer.id);
                        }}
                        className={`text-xs truncate ${
                          layer.layerType === 'masked' ? 'pl-2' : ''
                        }`}
                      >
                        {layer.name}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleLayerProp(layer.id, 'visible');
                      }}
                      className={`p-0.5 rounded hover:bg-white/10 ${
                        layer.visible ? 'text-neutral-300' : 'text-neutral-600'
                      }`}
                      title="Toggle Visibility"
                    >
                      {layer.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleLayerProp(layer.id, 'locked');
                      }}
                      className={`p-0.5 rounded hover:bg-white/10 ${
                        layer.locked ? 'text-amber-400' : 'text-neutral-600 hover:text-neutral-300'
                      }`}
                      title="Toggle Lock"
                    >
                      {layer.locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleLayerProp(layer.id, 'outline');
                      }}
                      title="Toggle Outline Mode"
                      className="w-3.5 h-3.5 rounded-xs border transition-colors"
                      style={{
                        borderColor: layer.color,
                        backgroundColor: layer.outline ? 'transparent' : layer.color,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Scrollable Frame Ruler & Cell Tracks */}
        <div ref={gridRef} className="flex-1 overflow-auto relative bg-[#151619]">
          <div
            className="relative"
            style={{ width: displayFrameCount * CELL_WIDTH }}
          >
            {/* Frame Ruler */}
            <div
              onPointerDown={handleRulerPointer}
              style={{
                backgroundImage:
                  'repeating-linear-gradient(to right, transparent 0, transparent 15px, #24272E 15px, #24272E 16px)',
              }}
              className="h-7 border-b border-[#2B2E35] bg-[#191B1F] sticky top-0 z-10 relative cursor-ew-resize"
            >
              {majorTicks.map((t) => (
                <div
                  key={t.idx}
                  style={{ left: t.idx * CELL_WIDTH, width: CELL_WIDTH }}
                  className="absolute top-0 bottom-0 pointer-events-none"
                >
                  <span className="absolute top-1 left-1 text-[10px] font-mono-tabular text-neutral-400 leading-none">
                    {t.label}
                  </span>
                  <div className="absolute bottom-0 left-0 w-px h-2 bg-neutral-500" />
                </div>
              ))}

              {/* Playhead Flag */}
              <div
                className="absolute top-0 bottom-0 w-4 bg-red-500/90 border border-red-300/80 rounded-t-xs pointer-events-none flex items-center justify-center"
                style={{ left: currentFrame * CELL_WIDTH }}
              >
                <div className="w-0.5 h-2.5 bg-white/90" />
              </div>
            </div>

            {/* Layer Frame Rows */}
            <div className="relative">
              {timeline.layers.map((layer) => {
                const isSelectedLayer = layer.id === activeLayerId;

                return (
                  <div
                    key={layer.id}
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const fIdx = Math.max(0, Math.floor((e.clientX - rect.left) / CELL_WIDTH));
                      onSelectFrame(fIdx, layer.id);
                    }}
                    style={{
                      backgroundImage:
                        'repeating-linear-gradient(to right, transparent 0, transparent 15px, #22252C 15px, #22252C 16px)',
                    }}
                    className={`h-8 border-b border-[#23252C] relative cursor-pointer ${
                      isSelectedLayer ? 'bg-[#1D2027]' : 'bg-[#16171B]'
                    }`}
                  >
                    {/* Rendered Frame Spans */}
                    {layer.frames.map((frame) => {
                      const hasElements = frame.elements.length > 0;
                      const spanW = Math.max(1, frame.duration) * CELL_WIDTH;
                      const isMotion = frame.tweenType === 'motion';
                      const isShape = frame.tweenType === 'shape';

                      let bgClass = hasElements
                        ? 'bg-[#2C303A] border-[#424856]'
                        : 'bg-[#22242B] border-[#333742]';
                      if (isMotion) bgClass = 'bg-indigo-950/85 border-indigo-500/70';
                      if (isShape) bgClass = 'bg-emerald-950/85 border-emerald-500/70';

                      return (
                        <div
                          key={frame.index}
                          style={{
                            left: frame.index * CELL_WIDTH,
                            width: spanW,
                          }}
                          title={
                            frame.name
                              ? `${frame.name} (Frame ${frame.index + 1}, ${frame.duration}f)`
                              : `Frame ${frame.index + 1} (${frame.duration}f)`
                          }
                          className={`absolute top-0.5 bottom-0.5 border rounded-xs flex items-center overflow-hidden cursor-pointer ${bgClass}`}
                        >
                          {/* Keyframe Dot */}
                          <span
                            className={`ml-1 w-2 h-2 rounded-full shrink-0 ${
                              hasElements
                                ? 'bg-neutral-100'
                                : 'border border-neutral-300 bg-transparent'
                            }`}
                          />

                          {/* Frame Label / Sound */}
                          {(frame.name || frame.soundName) && spanW > 36 && (
                            <span className="ml-1 text-[10px] text-amber-300 font-medium truncate">
                              {frame.soundName ? `♪ ${frame.name || frame.soundName}` : frame.name}
                            </span>
                          )}

                          {/* Tween Arrow Line */}
                          {(isMotion || isShape) && frame.duration > 1 && (
                            <div
                              className={`flex-1 mx-1 h-px relative ${
                                isMotion ? 'bg-indigo-400' : 'bg-emerald-400'
                              }`}
                            />
                          )}

                          {/* End-of-span marker */}
                          {frame.duration > 1 && !isMotion && !isShape && (
                            <span className="ml-auto mr-1 w-1.5 h-3 border border-neutral-400/70 rounded-xs shrink-0" />
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}

              {/* Active Frame Column Highlight */}
              <div
                className="absolute top-0 bottom-0 bg-white/[0.04] pointer-events-none"
                style={{ left: currentFrame * CELL_WIDTH, width: CELL_WIDTH }}
              />

              {/* Vertical Red Playhead Line across all layers */}
              <div
                className="absolute top-0 bottom-0 w-px bg-red-500 pointer-events-none z-10"
                style={{ left: currentFrame * CELL_WIDTH + CELL_WIDTH / 2 }}
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
});
