import React, { useRef, useState } from 'react';
import {
  FileUp,
  FolderOpen,
  Plus,
  Download,
  Film,
  AlertCircle,
  X,
  Clock,
} from 'lucide-react';
import type { FlaProject } from '../types/fla';
import {
  PROJECT_PRESETS,
  createBlankProject,
  createSampleBfbIntroProject,
  createSampleBouncingBallProject,
} from '../utils/sampleFlas';
import { exportFlaFile, parseFlaFile } from '../utils/flaParser';

export interface RecentProjectMeta {
  id: string;
  name: string;
  width: number;
  height: number;
  frameRate: number;
  lastModified: number;
}

interface WelcomeModalProps {
  isOpen: boolean;
  canDismiss: boolean;
  onClose: () => void;
  onOpenProject: (project: FlaProject) => void;
  recentProjects: RecentProjectMeta[];
  onLoadRecent: (id: string) => void;
}

export const WelcomeModal: React.FC<WelcomeModalProps> = ({
  isOpen,
  canDismiss,
  onClose,
  onOpenProject,
  recentProjects,
  onLoadRecent,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<'hub' | 'new'>('hub');
  const [isDragging, setIsDragging] = useState(false);
  const [isLoadingFla, setIsLoadingFla] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // New project form state
  const [projName, setProjName] = useState('Untitled Animation');
  const [selectedPreset, setSelectedPreset] = useState('bfb');
  const [width, setWidth] = useState(1280);
  const [height, setHeight] = useState(720);
  const [frameRate, setFrameRate] = useState(24);
  const [bgColor, setBgColor] = useState('#E0F2FE');

  if (!isOpen) return null;

  const handleSelectPreset = (presetId: string) => {
    setSelectedPreset(presetId);
    const p = PROJECT_PRESETS.find((x) => x.id === presetId);
    if (p) {
      setWidth(p.width);
      setHeight(p.height);
      setFrameRate(p.frameRate);
    }
  };

  const handleCreateNew = (e: React.FormEvent) => {
    e.preventDefault();
    const project = createBlankProject({
      name: projName.trim() || 'Untitled Animation',
      width,
      height,
      frameRate,
      backgroundColor: bgColor,
    });
    onOpenProject(project);
  };

  const handleFile = async (file: File) => {
    setErrorMsg(null);
    setIsLoadingFla(true);
    try {
      const project = await parseFlaFile(file);
      onOpenProject(project);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Unable to read this .fla file. Please verify it is a valid XFL .fla archive.'
      );
    } finally {
      setIsLoadingFla(false);
    }
  };

  const handleDownloadSampleFla = async () => {
    const sample = createSampleBfbIntroProject();
    const blob = await exportFlaFile(sample);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'BFB_Intro_Starter.fla';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-4xl bg-[#1C1D21] border border-[#2E3138] rounded-xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#2B2E35] bg-[#17181B]">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center text-white font-bold text-xs tracking-tight">
              AN
            </div>
            <div>
              <h1 className="text-base font-semibold text-neutral-100 leading-tight">
                Abode AniWeb
              </h1>
              <p className="text-xs text-neutral-400">
                High-Precision 2D Vector Animation Studio · Native .FLA Reader &amp; Exporter
              </p>
            </div>
          </div>
          {canDismiss && (
            <button
              onClick={onClose}
              className="p-1.5 rounded-md text-neutral-400 hover:text-white hover:bg-[#2A2D34] transition-colors"
              aria-label="Close welcome dialog"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {errorMsg && (
          <div className="mx-6 mt-5 p-3.5 rounded-lg bg-red-950/50 border border-red-800/70 flex items-start gap-3 text-sm text-red-200">
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <div className="flex-1">{errorMsg}</div>
            <button
              onClick={() => setErrorMsg(null)}
              className="text-red-300 hover:text-white shrink-0"
              aria-label="Dismiss error"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {mode === 'hub' ? (
          <div className="p-6 grid grid-cols-1 md:grid-cols-12 gap-6">
            {/* Left column: Primary actions (Create or Load FLA) */}
            <div className="md:col-span-7 flex flex-col gap-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <button
                  type="button"
                  onClick={() => setMode('new')}
                  className="group text-left p-5 rounded-lg bg-[#23252A] hover:bg-[#292C33] border border-[#32363F] hover:border-blue-500/70 transition-all cursor-pointer"
                >
                  <div className="w-10 h-10 rounded-lg bg-blue-600/15 border border-blue-500/30 flex items-center justify-center text-blue-400 mb-3 group-hover:bg-blue-600 group-hover:text-white transition-colors">
                    <Plus className="w-5 h-5" />
                  </div>
                  <div className="text-sm font-semibold text-neutral-100">
                    Create New Project
                  </div>
                  <div className="text-xs text-neutral-400 mt-1">
                    Configure stage size, frame rate, and start animating from scratch.
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isLoadingFla}
                  className="group text-left p-5 rounded-lg bg-[#23252A] hover:bg-[#292C33] border border-[#32363F] hover:border-blue-500/70 transition-all cursor-pointer disabled:opacity-60"
                >
                  <div className="w-10 h-10 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 mb-3 group-hover:bg-amber-500 group-hover:text-neutral-950 transition-colors">
                    <FolderOpen className="w-5 h-5" />
                  </div>
                  <div className="text-sm font-semibold text-neutral-100">
                    {isLoadingFla ? 'Reading FLA...' : 'Load a .FLA File'}
                  </div>
                  <div className="text-xs text-neutral-400 mt-1">
                    Open Adobe Animate / Flash XFL .fla archives or DOMDocument.xml.
                  </div>
                </button>
              </div>

              {/* Drag and Drop FLA zone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) handleFile(file);
                }}
                onClick={() => fileInputRef.current?.click()}
                className={`flex flex-col items-center justify-center text-center py-7 px-4 rounded-lg border border-dashed cursor-pointer transition-colors ${
                  isDragging
                    ? 'border-blue-400 bg-blue-950/30 text-blue-200'
                    : 'border-[#383C46] bg-[#18191C] hover:border-neutral-500 text-neutral-400'
                }`}
              >
                <FileUp className="w-6 h-6 mb-2 text-neutral-300" />
                <p className="text-sm font-medium text-neutral-200">
                  Drop your <span className="font-mono-tabular text-amber-400">.fla</span> or{' '}
                  <span className="font-mono-tabular text-amber-400">.xfl</span> file here
                </p>
                <p className="text-xs text-neutral-500 mt-1">
                  Reads scenes, layers, keyframes, classic &amp; shape tweens, vector edges, symbols, and bitmaps
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleFile(file);
                    e.target.value = '';
                  }}
                />
              </div>

              {/* Download sample FLA */}
              <div className="flex items-center justify-between pt-1 text-xs text-neutral-400">
                <span>Want to inspect or test a real .fla file?</span>
                <button
                  type="button"
                  onClick={handleDownloadSampleFla}
                  className="inline-flex items-center gap-1.5 text-blue-400 hover:text-blue-300 font-medium cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download Sample .fla
                </button>
              </div>
            </div>

            {/* Right column: Samples & Recent Projects */}
            <div className="md:col-span-5 flex flex-col gap-4 md:border-l md:border-[#2B2E35] md:pl-6">
              <div>
                <h2 className="text-xs font-semibold text-neutral-300 tracking-wide mb-2.5">
                  Starter Animated FLAs
                </h2>
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenProject(createSampleBfbIntroProject())}
                    className="flex items-center gap-3 p-3 rounded-lg bg-[#23252A] hover:bg-[#2A2D34] border border-[#30333C] text-left transition-colors cursor-pointer"
                  >
                    <Film className="w-4 h-4 text-blue-400 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-neutral-100 truncate">
                        BFB Intro Starter
                      </div>
                      <div className="text-xs text-neutral-400 font-mono-tabular">
                        1280×720 · 24 fps · Host &amp; Contestants
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenProject(createSampleBouncingBallProject())}
                    className="flex items-center gap-3 p-3 rounded-lg bg-[#23252A] hover:bg-[#2A2D34] border border-[#30333C] text-left transition-colors cursor-pointer"
                  >
                    <Film className="w-4 h-4 text-amber-400 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-neutral-100 truncate">
                        Bouncing Character
                      </div>
                      <div className="text-xs text-neutral-400 font-mono-tabular">
                        1280×720 · 24 fps · Nested blink symbol
                      </div>
                    </div>
                  </button>
                </div>
              </div>

              <div className="flex-1 min-h-0">
                <h2 className="text-xs font-semibold text-neutral-300 tracking-wide mb-2.5">
                  Recent Projects
                </h2>
                {recentProjects.length === 0 ? (
                  <div className="p-4 rounded-lg border border-[#2B2E35] bg-[#18191C] text-xs text-neutral-500">
                    Saved browser projects will appear here for quick reopening.
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5 max-h-44 overflow-y-auto pr-1">
                    {recentProjects.map((rp) => (
                      <button
                        key={rp.id}
                        type="button"
                        onClick={() => onLoadRecent(rp.id)}
                        className="flex items-center gap-2.5 px-3 py-2 rounded-md bg-[#222429] hover:bg-[#2A2D34] border border-[#2E3138] text-left transition-colors cursor-pointer"
                      >
                        <Clock className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-neutral-200 truncate">
                            {rp.name}
                          </div>
                          <div className="text-[11px] text-neutral-500 font-mono-tabular">
                            {rp.width}×{rp.height} · {rp.frameRate} fps
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreateNew} className="p-6 flex flex-col gap-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-neutral-100">
                New Animation Document
              </h2>
              <button
                type="button"
                onClick={() => setMode('hub')}
                className="text-xs text-neutral-400 hover:text-white cursor-pointer"
              >
                Back to Start
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-300 mb-2">
                Stage Presets
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {PROJECT_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleSelectPreset(preset.id)}
                    className={`p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                      selectedPreset === preset.id
                        ? 'bg-blue-600/15 border-blue-500 text-neutral-100'
                        : 'bg-[#23252A] border-[#32363F] text-neutral-300 hover:border-neutral-500'
                    }`}
                  >
                    <div className="text-xs font-semibold">{preset.label}</div>
                    <div className="text-[11px] text-neutral-400 font-mono-tabular mt-0.5">
                      {preset.detail}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-neutral-300 mb-1.5">
                  Project Name
                </label>
                <input
                  type="text"
                  value={projName}
                  onChange={(e) => setProjName(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-md bg-[#141517] border border-[#32363F] text-neutral-100 focus:outline-none focus:border-blue-500"
                  placeholder="My Animation"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-300 mb-1.5">
                  Stage Color
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={bgColor}
                    onChange={(e) => setBgColor(e.target.value)}
                    className="w-10 h-9 rounded bg-[#141517] border border-[#32363F] cursor-pointer p-0.5"
                  />
                  <input
                    type="text"
                    value={bgColor}
                    onChange={(e) => setBgColor(e.target.value)}
                    className="flex-1 px-3 py-2 text-sm font-mono-tabular rounded-md bg-[#141517] border border-[#32363F] text-neutral-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-neutral-300 mb-1.5">
                  Width (px)
                </label>
                <input
                  type="number"
                  min={64}
                  max={4096}
                  value={width}
                  onChange={(e) => setWidth(Number(e.target.value) || 1280)}
                  className="w-full px-3 py-2 text-sm font-mono-tabular rounded-md bg-[#141517] border border-[#32363F] text-neutral-100 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-300 mb-1.5">
                  Height (px)
                </label>
                <input
                  type="number"
                  min={64}
                  max={4096}
                  value={height}
                  onChange={(e) => setHeight(Number(e.target.value) || 720)}
                  className="w-full px-3 py-2 text-sm font-mono-tabular rounded-md bg-[#141517] border border-[#32363F] text-neutral-100 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-300 mb-1.5">
                  Frame Rate (fps)
                </label>
                <input
                  type="number"
                  min={1}
                  max={120}
                  value={frameRate}
                  onChange={(e) => setFrameRate(Number(e.target.value) || 24)}
                  className="w-full px-3 py-2 text-sm font-mono-tabular rounded-md bg-[#141517] border border-[#32363F] text-neutral-100 focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2 border-t border-[#2B2E35]">
              <button
                type="button"
                onClick={() => setMode('hub')}
                className="px-4 py-2 text-xs font-medium rounded-md text-neutral-300 hover:text-white hover:bg-[#2A2D34] transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-5 py-2 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-500 text-white transition-colors cursor-pointer"
              >
                Create Project
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
