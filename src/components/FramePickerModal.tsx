import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Box, Grid, Search, X } from 'lucide-react';
import type { FlaLibraryItem, FlaSymbolInstance, FlaSymbolItem } from '../types/fla';
import { renderSymbolFrameThumbnail } from '../utils/canvasRenderer';
import { getTimelineTotalFrames } from '../utils/timelineEngine';

interface FramePickerModalProps {
  isOpen: boolean;
  instance: FlaSymbolInstance | null;
  symbol: FlaSymbolItem | null;
  library: Record<string, FlaLibraryItem>;
  onChangeSymbol: (symbolName: string) => void;
  onSelectFrame: (firstFrame: number, loopMode?: FlaSymbolInstance['loop']) => void;
  onChangeLoop: (loopMode: FlaSymbolInstance['loop']) => void;
  onPlacePose: (symbolName: string, firstFrame: number, loopMode: FlaSymbolInstance['loop']) => void;
  onEnterSymbol: (symbolName: string) => void;
  onClose: () => void;
}

const FrameCell: React.FC<{
  symbol: FlaSymbolItem;
  frameIndex: number;
  label?: string;
  isSelected: boolean;
  library: Record<string, FlaLibraryItem>;
  onClick: () => void;
}> = React.memo(({ symbol, frameIndex, label, isSelected, library, onClick }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (canvasRef.current) {
      renderSymbolFrameThumbnail(canvasRef.current, symbol, frameIndex, library, () =>
        setTick((t) => t + 1)
      );
    }
  }, [symbol, frameIndex, library, tick]);

  return (
    <button
      type="button"
      onClick={onClick}
      className={`group flex flex-col rounded-md border text-left transition-colors cursor-pointer overflow-hidden ${
        isSelected
          ? 'bg-blue-600/20 border-blue-500 ring-1 ring-blue-500/60'
          : 'bg-[#17181B] border-[#2C2F37] hover:border-neutral-500 hover:bg-[#22252C]'
      }`}
    >
      <div className="h-24 w-full bg-[#202228] flex items-center justify-center p-1.5">
        <canvas ref={canvasRef} width={140} height={96} className="w-full h-full object-contain" />
      </div>
      <div className="px-2 py-1.5 flex items-center justify-between gap-1.5 border-t border-[#262931] w-full">
        <span
          className={`text-xs font-mono-tabular font-semibold ${
            isSelected ? 'text-blue-300' : 'text-neutral-200'
          }`}
        >
          Frame {frameIndex + 1}
        </span>
        {label && (
          <span className="text-[11px] text-neutral-400 truncate max-w-[85px]" title={label}>
            {label}
          </span>
        )}
      </div>
    </button>
  );
});

export const FramePickerModal: React.FC<FramePickerModalProps> = ({
  isOpen,
  instance,
  symbol,
  library,
  onChangeSymbol,
  onSelectFrame,
  onChangeLoop,
  onPlacePose,
  onEnterSymbol,
  onClose,
}) => {
  const [filterText, setFilterText] = useState('');
  const [lockSingleFrame, setLockSingleFrame] = useState(true);
  const [draftFrame, setDraftFrame] = useState(0);
  const [draftLoop, setDraftLoop] = useState<FlaSymbolInstance['loop']>('single frame');

  const allSymbols = useMemo(
    () =>
      Object.values(library)
        .filter((item): item is FlaSymbolItem => item.kind === 'symbol')
        .sort((a, b) => a.name.localeCompare(b.name)),
    [library]
  );

  const isEditingSelectedInstance =
    Boolean(instance && symbol && instance.libraryItemName === symbol.name);

  useEffect(() => {
    if (isOpen) {
      setFilterText('');
      if (isEditingSelectedInstance && instance) {
        setDraftFrame(instance.firstFrame);
        setDraftLoop(instance.loop);
      } else {
        setDraftFrame(0);
        setDraftLoop('single frame');
      }
    }
  }, [isOpen, symbol?.name, isEditingSelectedInstance, instance]);

  const totalFrames = useMemo(
    () => (symbol ? Math.max(1, getTimelineTotalFrames(symbol.timeline)) : 1),
    [symbol]
  );

  const frameLabels = useMemo(() => {
    const map = new Map<number, string>();
    if (!symbol) return map;
    for (const layer of symbol.timeline.layers) {
      for (const f of layer.frames) {
        if (f.name && !map.has(f.index)) {
          map.set(f.index, f.name);
        }
      }
    }
    return map;
  }, [symbol]);

  const visibleFrames = useMemo(() => {
    const query = filterText.trim().toLowerCase();
    const list: Array<{ index: number; label?: string }> = [];
    for (let i = 0; i < totalFrames; i++) {
      const label = frameLabels.get(i);
      if (
        !query ||
        String(i + 1).includes(query) ||
        (label && label.toLowerCase().includes(query))
      ) {
        list.push({ index: i, label });
      }
    }
    return list;
  }, [totalFrames, frameLabels, filterText]);

  if (!isOpen) return null;

  const activeLoop = isEditingSelectedInstance && instance ? instance.loop : draftLoop;
  const activeFrame = isEditingSelectedInstance && instance ? instance.firstFrame : draftFrame;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4">
      <div className="w-full max-w-3xl max-h-[85vh] bg-[#1C1D21] border border-[#2E3138] rounded-xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 bg-[#17181B] border-b border-[#2B2E35] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <Grid className="w-4 h-4 text-blue-400 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="text-sm font-semibold text-neutral-100 whitespace-nowrap">
                  Frame Picker
                </h2>
                {allSymbols.length > 0 && (
                  <select
                    value={symbol?.name || ''}
                    onChange={(e) => onChangeSymbol(e.target.value)}
                    className="px-2.5 py-1 text-xs rounded bg-[#141517] border border-[#32363F] text-neutral-100 focus:outline-none focus:border-blue-500 max-w-[260px]"
                  >
                    {allSymbols.map((s) => (
                      <option key={s.name} value={s.name}>
                        {s.name} ({Math.max(1, getTimelineTotalFrames(s.timeline))}f)
                      </option>
                    ))}
                  </select>
                )}
              </div>
              {symbol && (
                <p className="text-xs text-neutral-400 font-mono-tabular mt-0.5">
                  {totalFrames} frames · Selected: Frame {activeFrame + 1} · {activeLoop}
                  {isEditingSelectedInstance ? ' · Editing Stage Instance' : ' · Library Preview'}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-neutral-400 hover:text-white hover:bg-[#2A2D34] transition-colors cursor-pointer"
            aria-label="Close frame picker"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Controls Bar */}
        {symbol && (
          <div className="px-5 py-3 bg-[#1A1B1F] border-b border-[#2B2E35] flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-1 p-0.5 rounded-md bg-[#121316] border border-[#2A2D35]">
              {(['single frame', 'loop', 'play once'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => {
                    setDraftLoop(mode);
                    if (isEditingSelectedInstance) {
                      onChangeLoop(mode);
                    }
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded capitalize transition-colors cursor-pointer whitespace-nowrap ${
                    activeLoop === mode
                      ? 'bg-[#282B33] text-white'
                      : 'text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-1.5 text-xs text-neutral-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={lockSingleFrame}
                  onChange={(e) => setLockSingleFrame(e.target.checked)}
                  className="accent-blue-500 rounded"
                />
                Set Single Frame on pick
              </label>

              <div className="relative w-44">
                <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Filter frame or label..."
                  className="w-full pl-8 pr-2.5 py-1 text-xs rounded bg-[#141517] border border-[#32363F] text-neutral-100 focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>
          </div>
        )}

        {/* Frame Thumbnail Grid */}
        <div className="flex-1 overflow-y-auto p-5">
          {!symbol || allSymbols.length === 0 ? (
            <div className="py-16 text-center flex flex-col items-center gap-2 text-xs text-neutral-400">
              <Box className="w-8 h-8 text-neutral-600" />
              <p className="text-sm font-medium text-neutral-200">No Symbols in Library Yet</p>
              <p className="max-w-sm text-neutral-400">
                Load a .fla file, click New Symbol in Library, or select artwork on stage and click Convert to Symbol to pick poses here.
              </p>
            </div>
          ) : visibleFrames.length === 0 ? (
            <div className="py-12 text-center text-xs text-neutral-500">
              No frames match &ldquo;{filterText}&rdquo;.
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-3">
              {visibleFrames.map((f) => (
                <FrameCell
                  key={f.index}
                  symbol={symbol}
                  frameIndex={f.index}
                  label={f.label}
                  isSelected={activeFrame === f.index}
                  library={library}
                  onClick={() => {
                    const nextLoop = lockSingleFrame ? 'single frame' : activeLoop;
                    setDraftFrame(f.index);
                    if (lockSingleFrame) setDraftLoop('single frame');
                    if (isEditingSelectedInstance) {
                      onSelectFrame(f.index, lockSingleFrame ? 'single frame' : undefined);
                    } else {
                      setDraftFrame(f.index);
                      setDraftLoop(nextLoop);
                    }
                  }}
                />
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-[#17181B] border-t border-[#2B2E35] flex items-center justify-between gap-3 text-xs text-neutral-400 shrink-0">
          <span className="truncate">
            {isEditingSelectedInstance
              ? 'Click any pose to update this instance on the current timeline frame.'
              : symbol
              ? 'Select a frame pose and click Place Pose on Stage to insert it at the playhead.'
              : 'Add or load symbols to inspect individual poses.'}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            {symbol && (
              <button
                type="button"
                onClick={() => {
                  onEnterSymbol(symbol.name);
                  onClose();
                }}
                className="px-3 py-1.5 rounded-md bg-[#252830] hover:bg-[#31353E] border border-[#343842] text-neutral-200 font-medium cursor-pointer"
              >
                Edit Symbol
              </button>
            )}
            {symbol && !isEditingSelectedInstance && (
              <button
                type="button"
                onClick={() => {
                  onPlacePose(symbol.name, draftFrame, draftLoop);
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
              >
                <ArrowUpRight className="w-3.5 h-3.5" />
                Place Pose (Frame {draftFrame + 1})
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white font-semibold cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
