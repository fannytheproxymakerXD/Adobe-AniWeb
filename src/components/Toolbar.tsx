import React from 'react';
import {
  MousePointer2,
  Maximize2,
  Brush,
  Minus,
  Square,
  Circle,
  Type,
  PaintBucket,
  Pipette,
  Eraser,
  Hand,
  ZoomIn,
  ArrowLeftRight,
} from 'lucide-react';
import type { StudioTool } from '../types/fla';

interface ToolbarProps {
  activeTool: StudioTool;
  onSelectTool: (tool: StudioTool) => void;
  fillColor: string;
  strokeColor: string;
  onChangeFillColor: (color: string) => void;
  onChangeStrokeColor: (color: string) => void;
  onSwapColors: () => void;
}

const TOOL_LIST: Array<{
  id: StudioTool;
  label: string;
  shortcut: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'select', label: 'Selection Tool', shortcut: 'V', icon: MousePointer2 },
  { id: 'transform', label: 'Free Transform', shortcut: 'Q', icon: Maximize2 },
  { id: 'brush', label: 'Brush Tool', shortcut: 'B', icon: Brush },
  { id: 'line', label: 'Line Tool', shortcut: 'N', icon: Minus },
  { id: 'rect', label: 'Rectangle Tool', shortcut: 'R', icon: Square },
  { id: 'oval', label: 'Oval Tool', shortcut: 'O', icon: Circle },
  { id: 'text', label: 'Text Tool', shortcut: 'T', icon: Type },
  { id: 'bucket', label: 'Paint Bucket', shortcut: 'K', icon: PaintBucket },
  { id: 'eyedropper', label: 'Eyedropper', shortcut: 'I', icon: Pipette },
  { id: 'eraser', label: 'Eraser Tool', shortcut: 'E', icon: Eraser },
  { id: 'hand', label: 'Hand Tool', shortcut: 'H', icon: Hand },
  { id: 'zoom', label: 'Zoom Tool', shortcut: 'Z', icon: ZoomIn },
];

export const Toolbar: React.FC<ToolbarProps> = ({
  activeTool,
  onSelectTool,
  fillColor,
  strokeColor,
  onChangeFillColor,
  onChangeStrokeColor,
  onSwapColors,
}) => {
  return (
    <aside className="w-12 bg-[#1A1B1F] border-r border-[#2B2E35] flex flex-col items-center py-2.5 gap-1 select-none shrink-0 z-20">
      <div className="flex flex-col items-center gap-1 flex-1 overflow-y-auto w-full px-1.5">
        {TOOL_LIST.map((tool) => {
          const Icon = tool.icon;
          const active = activeTool === tool.id;
          return (
            <button
              key={tool.id}
              type="button"
              onClick={() => onSelectTool(tool.id)}
              title={`${tool.label} (${tool.shortcut})`}
              aria-label={tool.label}
              className={`w-9 h-9 rounded-md flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                active
                  ? 'bg-blue-600 text-white'
                  : 'text-neutral-400 hover:text-neutral-100 hover:bg-[#272A31]'
              }`}
            >
              <Icon className="w-4 h-4" />
            </button>
          );
        })}
      </div>

      {/* Color Swatches */}
      <div className="pt-2.5 border-t border-[#2B2E35] w-full flex flex-col items-center gap-2 px-1.5">
        <div className="relative w-8 h-8">
          {/* Stroke Swatch (back) */}
          <label
            title="Stroke Color"
            className="absolute bottom-0 right-0 w-5 h-5 rounded border border-neutral-500 cursor-pointer overflow-hidden"
            style={{ backgroundColor: strokeColor === 'none' ? '#1A1B1F' : strokeColor }}
          >
            <input
              type="color"
              value={strokeColor === 'none' ? '#000000' : strokeColor}
              onChange={(e) => onChangeStrokeColor(e.target.value)}
              className="opacity-0 w-full h-full cursor-pointer"
            />
          </label>
          {/* Fill Swatch (front) */}
          <label
            title="Fill Color"
            className="absolute top-0 left-0 w-5 h-5 rounded border border-white/80 shadow cursor-pointer overflow-hidden"
            style={{ backgroundColor: fillColor === 'none' ? '#1A1B1F' : fillColor }}
          >
            <input
              type="color"
              value={fillColor === 'none' ? '#2563EB' : fillColor}
              onChange={(e) => onChangeFillColor(e.target.value)}
              className="opacity-0 w-full h-full cursor-pointer"
            />
          </label>
        </div>

        <button
          type="button"
          onClick={onSwapColors}
          title="Swap Fill & Stroke"
          className="p-1 rounded text-neutral-400 hover:text-white hover:bg-[#272A31] transition-colors cursor-pointer"
        >
          <ArrowLeftRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </aside>
  );
};
