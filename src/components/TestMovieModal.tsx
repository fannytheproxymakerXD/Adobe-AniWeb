import React, { useEffect, useRef, useState } from 'react';
import { X, Play, Pause, RotateCcw, Download, Film, Volume2, VolumeX } from 'lucide-react';
import type { FlaProject, RenderQuality } from '../types/fla';
import { renderProjectFrame } from '../utils/canvasRenderer';
import { getTimelineTotalFrames } from '../utils/timelineEngine';
import { stopAllAudio, triggerTimelineFrameAudio } from '../utils/audioEngine';

interface TestMovieModalProps {
  isOpen: boolean;
  project: FlaProject;
  renderQuality: RenderQuality;
  onChangeRenderQuality: (q: RenderQuality) => void;
  onClose: () => void;
  onExportWebm: () => void;
  onSaveFla: () => void;
  isExporting: boolean;
}

export const TestMovieModal: React.FC<TestMovieModalProps> = ({
  isOpen,
  project,
  renderQuality,
  onChangeRenderQuality,
  onClose,
  onExportWebm,
  onSaveFla,
  isExporting,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [muted, setMuted] = useState(false);
  const [assetTick, setAssetTick] = useState(0);
  const lastTriggeredRef = useRef(-1);
  const activeScene = project.scenes[project.currentSceneIndex] || project.scenes[0];
  const totalFrames = getTimelineTotalFrames(activeScene);

  useEffect(() => {
    if (!isOpen) {
      stopAllAudio();
      lastTriggeredRef.current = -1;
      return;
    }
    setFrame(0);
    setPlaying(true);
    lastTriggeredRef.current = -1;
    return () => {
      stopAllAudio();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !playing) {
      if (!playing) stopAllAudio();
      return;
    }
    const total = Math.max(1, totalFrames);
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
        setFrame((f) => {
          const next = (f + steps) % total;
          if (next < f) stopAllAudio();
          return next;
        });
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isOpen, playing, project.frameRate, totalFrames]);

  useEffect(() => {
    if (!isOpen || !playing || muted) return;
    if (lastTriggeredRef.current !== frame) {
      lastTriggeredRef.current = frame;
      triggerTimelineFrameAudio(activeScene, frame, project.library, muted);
    }
  }, [isOpen, playing, muted, frame, activeScene, project.library]);

  useEffect(() => {
    if (!isOpen || !canvasRef.current) return;
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;
    renderProjectFrame(ctx, project, activeScene, frame, {
      showBackground: true,
      showGuides: false,
      onAssetLoad: () => setAssetTick((t) => t + 1),
      quality: renderQuality,
    });
  }, [isOpen, project, activeScene, frame, assetTick, renderQuality]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-6">
      <div className="w-full max-w-5xl bg-[#18191C] border border-[#2E3138] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-5 py-3 bg-[#141517] border-b border-[#2B2E35] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="text-sm font-semibold text-neutral-100">
              {project.name} — Preview Player
            </span>
            <span className="text-xs font-mono-tabular text-neutral-400">
              {project.width}×{project.height} · {project.frameRate} fps · {totalFrames} frames
            </span>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={renderQuality}
              onChange={(e) => onChangeRenderQuality(e.target.value as RenderQuality)}
              title="Preview Render Quality"
              className="px-2 py-1 text-xs rounded bg-[#1D1F24] border border-[#32363F] text-neutral-200 focus:outline-none cursor-pointer"
            >
              <option value="draft">Draft</option>
              <option value="high">High</option>
              <option value="ultra">Ultra 2×</option>
            </select>
            <button
              type="button"
              onClick={() => {
                stopAllAudio();
                onClose();
              }}
              className="p-1.5 rounded text-neutral-400 hover:text-white hover:bg-[#262930] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 bg-[#101113] flex items-center justify-center p-6 min-h-0 overflow-hidden">
          <canvas
            ref={canvasRef}
            width={project.width}
            height={project.height}
            className="max-w-full max-h-full object-contain rounded shadow-2xl border border-white/10"
          />
        </div>

        <div className="px-5 py-3 bg-[#17181B] border-t border-[#2B2E35] flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPlaying((p) => !p)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
            >
              {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {playing ? 'Pause' : 'Play'}
            </button>
            <button
              type="button"
              onClick={() => {
                stopAllAudio();
                lastTriggeredRef.current = -1;
                setFrame(0);
              }}
              className="p-1.5 rounded text-neutral-300 hover:text-white hover:bg-[#262930] cursor-pointer"
              title="Restart"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setMuted((m) => {
                  if (!m) stopAllAudio();
                  return !m;
                });
              }}
              className={`p-1.5 rounded cursor-pointer ${
                muted ? 'bg-red-600/20 text-red-400' : 'text-neutral-300 hover:text-white hover:bg-[#262930]'
              }`}
              title={muted ? 'Unmute' : 'Mute'}
            >
              {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
            </button>
          </div>

          <div className="flex-1 flex items-center gap-3">
            <input
              type="range"
              min={0}
              max={Math.max(0, totalFrames - 1)}
              value={frame}
              onChange={(e) => {
                setPlaying(false);
                stopAllAudio();
                setFrame(Number(e.target.value));
              }}
              className="flex-1 accent-blue-500"
            />
            <span className="text-xs font-mono-tabular text-neutral-300 w-20 text-right">
              {frame + 1} / {totalFrames}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onSaveFla}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium bg-[#252830] hover:bg-[#2F333D] text-neutral-200 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Save .FLA
            </button>
            <button
              type="button"
              onClick={onExportWebm}
              disabled={isExporting}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer disabled:opacity-50"
            >
              <Film className="w-3.5 h-3.5" />
              {isExporting ? 'Rendering WebM...' : 'Export WebM'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
