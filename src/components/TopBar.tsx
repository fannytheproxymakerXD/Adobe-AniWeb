import React, { useRef, useState } from 'react';
import {
  FilePlus2,
  FolderOpen,
  Save,
  Play,
  Download,
  Undo2,
  Redo2,
  ChevronDown,
  Image as ImageIcon,
  Film,
  FileArchive,
  Grid,
} from 'lucide-react';
import type { FlaProject } from '../types/fla';

interface TopBarProps {
  project: FlaProject;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onShowWelcome: () => void;
  onLoadFlaFile: (file: File) => void;
  onSaveFla: () => void;
  onExportPng: () => void;
  onExportWebm: () => void;
  onOpenFramePicker: () => void;
  onTestMovie: () => void;
  onSwitchScene: (index: number) => void;
  onRenameProject: (name: string) => void;
  isExporting: boolean;
}

export const TopBar: React.FC<TopBarProps> = ({
  project,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onShowWelcome,
  onLoadFlaFile,
  onSaveFla,
  onExportPng,
  onExportWebm,
  onOpenFramePicker,
  onTestMovie,
  onSwitchScene,
  onRenameProject,
  isExporting,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(project.name);

  const commitName = () => {
    setEditingName(false);
    if (draftName.trim() && draftName.trim() !== project.name) {
      onRenameProject(draftName.trim());
    } else {
      setDraftName(project.name);
    }
  };

  return (
    <header className="h-12 px-4 bg-[#18191C] border-b border-[#2B2E35] flex items-center justify-between gap-4 select-none shrink-0 z-30">
      {/* Left: Brand & Active Document */}
      <div className="flex items-center gap-4 min-w-0">
        <button
          type="button"
          onClick={onShowWelcome}
          className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 cursor-pointer group"
          title="Open Start Screen"
        >
          <span className="w-6 h-6 rounded bg-blue-600 flex items-center justify-center text-[10px] font-bold text-white">
            AN
          </span>
          <span className="text-sm font-bold tracking-tight text-neutral-100 group-hover:text-blue-400 transition-colors">
            Abode AniWeb
          </span>
        </button>

        <span className="text-neutral-600 shrink-0">/</span>

        {editingName ? (
          <input
            autoFocus
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitName();
              if (e.key === 'Escape') {
                setDraftName(project.name);
                setEditingName(false);
              }
            }}
            className="px-2 py-0.5 text-xs font-medium bg-[#111214] border border-blue-500 rounded text-white focus:outline-none w-48"
          />
        ) : (
          <button
            type="button"
            onClick={() => {
              setDraftName(project.name);
              setEditingName(true);
            }}
            className="text-xs font-medium text-neutral-200 hover:text-white truncate max-w-[200px] cursor-text"
            title="Click to rename project"
          >
            {project.name}.fla
          </button>
        )}

        <span className="hidden lg:inline text-xs text-neutral-500 font-mono-tabular whitespace-nowrap shrink-0">
          {project.width}×{project.height} · {project.frameRate} fps
        </span>

        {project.scenes.length > 1 && (
          <select
            value={project.currentSceneIndex}
            onChange={(e) => onSwitchScene(Number(e.target.value))}
            className="px-2 py-1 text-xs rounded bg-[#23252A] border border-[#32363F] text-neutral-200 focus:outline-none"
          >
            {project.scenes.map((sc, idx) => (
              <option key={sc.name + idx} value={idx}>
                {sc.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Center / File Actions */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo}
          title="Undo (Ctrl+Z)"
          className="p-1.5 rounded text-neutral-300 hover:text-white hover:bg-[#262930] disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
        >
          <Undo2 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={onRedo}
          disabled={!canRedo}
          title="Redo (Ctrl+Y)"
          className="p-1.5 rounded text-neutral-300 hover:text-white hover:bg-[#262930] disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer mr-1"
        >
          <Redo2 className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onShowWelcome}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium text-neutral-200 hover:text-white hover:bg-[#262930] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <FilePlus2 className="w-3.5 h-3.5" />
          New
        </button>

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium text-neutral-200 hover:text-white hover:bg-[#262930] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <FolderOpen className="w-3.5 h-3.5 text-amber-400" />
          Load .FLA
        </button>
        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onLoadFlaFile(f);
            e.target.value = '';
          }}
        />

        <button
          type="button"
          onClick={onSaveFla}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium text-neutral-200 hover:text-white hover:bg-[#262930] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Save className="w-3.5 h-3.5 text-blue-400" />
          Save .FLA
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => setExportOpen((v) => !v)}
            disabled={isExporting}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-medium text-neutral-200 hover:text-white hover:bg-[#262930] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            {isExporting ? 'Exporting...' : 'Export'}
            <ChevronDown className="w-3 h-3 opacity-70" />
          </button>

          {exportOpen && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => setExportOpen(false)}
              />
              <div className="absolute right-0 mt-1.5 w-52 rounded-lg bg-[#222429] border border-[#343842] shadow-xl py-1 z-50">
                <button
                  type="button"
                  onClick={() => {
                    setExportOpen(false);
                    onSaveFla();
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-neutral-200 hover:bg-[#2C3038] text-left cursor-pointer"
                >
                  <FileArchive className="w-3.5 h-3.5 text-amber-400" />
                  Export .FLA Archive (XFL)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportOpen(false);
                    onExportWebm();
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-neutral-200 hover:bg-[#2C3038] text-left cursor-pointer"
                >
                  <Film className="w-3.5 h-3.5 text-blue-400" />
                  Export Video (.WebM)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportOpen(false);
                    onExportPng();
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-neutral-200 hover:bg-[#2C3038] text-left cursor-pointer"
                >
                  <ImageIcon className="w-3.5 h-3.5 text-emerald-400" />
                  Export Current Frame (.PNG)
                </button>
              </div>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={onOpenFramePicker}
          className="ml-1 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-[#252830] hover:bg-[#31353E] border border-[#343842] text-neutral-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          title="Open Frame Picker for symbols and poses"
        >
          <Grid className="w-3.5 h-3.5 text-blue-400" />
          Frame Picker
        </button>

        <button
          type="button"
          onClick={onTestMovie}
          className="ml-1 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          title="Preview full animation (Ctrl+Enter)"
        >
          <Play className="w-3.5 h-3.5 fill-current" />
          Test Movie
        </button>
      </div>
    </header>
  );
};
