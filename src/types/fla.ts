export interface Matrix2D {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface GradientEntry {
  color: string;
  alpha: number;
  ratio: number;
}

export type FlaFillStyle =
  | {
      index: number;
      type: 'solid';
      color: string;
      alpha: number;
    }
  | {
      index: number;
      type: 'linear';
      matrix: Matrix2D;
      spreadMethod?: string;
      entries: GradientEntry[];
    }
  | {
      index: number;
      type: 'radial';
      matrix: Matrix2D;
      focalPointRatio?: number;
      entries: GradientEntry[];
    }
  | {
      index: number;
      type: 'bitmap';
      bitmapPath: string;
      matrix: Matrix2D;
    };

export interface FlaStrokeStyle {
  index: number;
  weight: number;
  color: string;
  alpha: number;
  caps?: 'round' | 'square' | 'none';
  joints?: 'round' | 'miter' | 'bevel';
}

export type VectorSegment =
  | { type: 'M'; x: number; y: number }
  | { type: 'L'; x: number; y: number }
  | { type: 'Q'; cx: number; cy: number; x: number; y: number };

export interface FlaFillPath {
  fillStyleIndex: number;
  subpaths: VectorSegment[][];
}

export interface FlaStrokePath {
  strokeStyleIndex: number;
  subpaths: VectorSegment[][];
}

export interface RawEdgeRecord {
  fillStyle0: number;
  fillStyle1: number;
  strokeStyle: number;
  edges: string;
}

export interface FlaShapeElement {
  id: string;
  kind: 'shape';
  matrix: Matrix2D;
  transformationPoint: Point2D;
  fills: FlaFillStyle[];
  strokes: FlaStrokeStyle[];
  fillPaths: FlaFillPath[];
  strokePaths: FlaStrokePath[];
  rawEdges?: RawEdgeRecord[];
}

export type FlaFilter =
  | {
      type: 'dropShadow';
      blurX: number;
      blurY: number;
      distance: number;
      angle: number;
      color: string;
      alpha: number;
    }
  | {
      type: 'glow';
      blurX: number;
      blurY: number;
      color: string;
      alpha: number;
    }
  | {
      type: 'blur';
      blurX: number;
      blurY: number;
    };

export interface FlaSymbolInstance {
  id: string;
  kind: 'symbol';
  libraryItemName: string;
  symbolType: 'graphic' | 'movie clip' | 'button';
  loop: 'loop' | 'play once' | 'single frame';
  firstFrame: number;
  matrix: Matrix2D;
  transformationPoint: Point2D;
  alphaMultiplier: number;
  tintColor?: string;
  tintMultiplier?: number;
  brightness?: number;
  redMultiplier?: number;
  greenMultiplier?: number;
  blueMultiplier?: number;
  redOffset?: number;
  greenOffset?: number;
  blueOffset?: number;
  alphaOffset?: number;
  blendMode?: string;
  filters?: FlaFilter[];
  hasExplicitSymbolType?: boolean;
}

export interface FlaBitmapInstance {
  id: string;
  kind: 'bitmap';
  libraryItemName: string;
  matrix: Matrix2D;
  transformationPoint: Point2D;
}

export interface FlaTextElement {
  id: string;
  kind: 'text';
  text: string;
  width: number;
  height: number;
  fontSize: number;
  fontFamily: string;
  color: string;
  align: 'left' | 'center' | 'right';
  bold: boolean;
  italic: boolean;
  matrix: Matrix2D;
  transformationPoint: Point2D;
  filters?: FlaFilter[];
}

export type FlaElement =
  | FlaShapeElement
  | FlaSymbolInstance
  | FlaBitmapInstance
  | FlaTextElement;

export interface FlaFrame {
  index: number;
  duration: number;
  name?: string;
  tweenType: 'none' | 'motion' | 'shape';
  acceleration: number;
  motionTweenRotate?: 'none' | 'auto' | 'clockwise' | 'counter-clockwise';
  motionTweenRotateTimes?: number;
  elements: FlaElement[];
  soundName?: string;
  soundSync?: 'event' | 'start' | 'stop' | 'stream';
}

export interface FlaLayer {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  locked: boolean;
  outline: boolean;
  layerType: 'normal' | 'guide' | 'mask' | 'masked' | 'folder';
  parentLayerIndex?: number;
  frames: FlaFrame[];
}

export interface FlaTimeline {
  name: string;
  layers: FlaLayer[];
}

export interface FlaSymbolItem {
  kind: 'symbol';
  name: string;
  itemType: 'graphic' | 'movie clip' | 'button';
  timeline: FlaTimeline;
  href?: string;
  aliases?: string[];
}

export interface FlaBitmapItem {
  kind: 'bitmap';
  name: string;
  width: number;
  height: number;
  dataUrl: string;
  href?: string;
  aliases?: string[];
}

export interface FlaSoundItem {
  kind: 'sound';
  name: string;
  dataUrl?: string;
  href?: string;
  aliases?: string[];
}

export type FlaLibraryItem = FlaSymbolItem | FlaBitmapItem | FlaSoundItem;

export interface FlaProject {
  id: string;
  name: string;
  width: number;
  height: number;
  frameRate: number;
  backgroundColor: string;
  scenes: FlaTimeline[];
  currentSceneIndex: number;
  library: Record<string, FlaLibraryItem>;
  sourceFormat?: string;
  parseWarnings?: string[];
  lastModified: number;
}

export type StudioTool =
  | 'select'
  | 'transform'
  | 'brush'
  | 'line'
  | 'rect'
  | 'oval'
  | 'text'
  | 'bucket'
  | 'eyedropper'
  | 'eraser'
  | 'hand'
  | 'zoom';

export type RenderQuality = 'draft' | 'high' | 'ultra';

export interface BoundsBox {
  x: number;
  y: number;
  width: number;
  height: number;
}
