import type { FlaProject, FlaSymbolInstance } from '../types/fla';
import { createOvalShape, createRectShape, createStrokePolylineShape, createTextElementAt } from './canvasRenderer';
import { nextId } from './flaParser';
import { composeMatrix } from './matrixMath';

export interface ProjectPreset {
  id: string;
  label: string;
  width: number;
  height: number;
  frameRate: number;
  detail: string;
}

export const PROJECT_PRESETS: ProjectPreset[] = [
  { id: 'bfb', label: 'BFB Intro HD', width: 1280, height: 720, frameRate: 24, detail: '1280 × 720 · 24 fps' },
  { id: 'fhd', label: 'Full HD 1080p', width: 1920, height: 1080, frameRate: 24, detail: '1920 × 1080 · 24 fps' },
  { id: 'classic', label: 'Classic BFDI', width: 550, height: 400, frameRate: 24, detail: '550 × 400 · 24 fps' },
  { id: 'square', label: 'Square Short', width: 1080, height: 1080, frameRate: 30, detail: '1080 × 1080 · 30 fps' },
];

export function createBlankProject(opts: {
  name: string;
  width: number;
  height: number;
  frameRate: number;
  backgroundColor: string;
}): FlaProject {
  return {
    id: nextId('proj'),
    name: opts.name || 'Untitled Animation',
    width: Math.max(64, Math.min(4096, opts.width)),
    height: Math.max(64, Math.min(4096, opts.height)),
    frameRate: Math.max(1, Math.min(120, opts.frameRate)),
    backgroundColor: opts.backgroundColor || '#FFFFFF',
    scenes: [
      {
        name: 'Scene 1',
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
                duration: 24,
                tweenType: 'none',
                acceleration: 0,
                elements: [],
              },
            ],
          },
        ],
      },
    ],
    currentSceneIndex: 0,
    library: {},
    sourceFormat: 'Abode AniWeb Project',
    lastModified: Date.now(),
  };
}

export function createSampleBfbIntroProject(): FlaProject {
  // BFB-style Host (Number-inspired blue buddy with expressive face & limbs)
  const hostBody = createRectShape(-48, -75, 96, 150, '#2563EB', '#1E3A8A', 5);
  const hostEyeL = createOvalShape(-26, -38, 18, 22, '#FFFFFF', '#0F172A', 3);
  const hostEyeR = createOvalShape(8, -38, 18, 22, '#FFFFFF', '#0F172A', 3);
  const hostPupilL = createOvalShape(-19, -30, 8, 10, '#0F172A', 'none', 0);
  const hostPupilR = createOvalShape(15, -30, 8, 10, '#0F172A', 'none', 0);
  const hostSmile = createStrokePolylineShape(
    [
      { x: -20, y: 8 },
      { x: 0, y: 24 },
      { x: 20, y: 8 },
    ],
    '#0F172A',
    5
  );
  const hostArmL = createStrokePolylineShape(
    [
      { x: -48, y: 0 },
      { x: -84, y: -34 },
    ],
    '#0F172A',
    7
  );
  const hostArmR = createStrokePolylineShape(
    [
      { x: 48, y: 0 },
      { x: 86, y: -32 },
    ],
    '#0F172A',
    7
  );
  const hostLegL = createStrokePolylineShape(
    [
      { x: -20, y: 75 },
      { x: -24, y: 120 },
    ],
    '#0F172A',
    7
  );
  const hostLegR = createStrokePolylineShape(
    [
      { x: 20, y: 75 },
      { x: 24, y: 120 },
    ],
    '#0F172A',
    7
  );

  // Contestant 1: Emerald Cube Buddy
  const cubeBody = createRectShape(-46, -46, 92, 92, '#22C55E', '#14532D', 5);
  const cEyeL = createOvalShape(-22, -16, 13, 16, '#0F172A', 'none', 0);
  const cEyeR = createOvalShape(9, -16, 13, 16, '#0F172A', 'none', 0);
  const cMouth = createOvalShape(-14, 10, 28, 16, '#0F172A', 'none', 0);
  const cLegL = createStrokePolylineShape([{ x: -18, y: 46 }, { x: -20, y: 84 }], '#0F172A', 6);
  const cLegR = createStrokePolylineShape([{ x: 18, y: 46 }, { x: 20, y: 84 }], '#0F172A', 6);

  // Contestant 2: Sunny Star Circle Buddy
  const sunBody = createOvalShape(-52, -52, 104, 104, '#FACC15', '#A16207', 5);
  const sArmL = createStrokePolylineShape([{ x: -50, y: 0 }, { x: -82, y: -22 }], '#0F172A', 6);
  const sArmR = createStrokePolylineShape([{ x: 50, y: 0 }, { x: 82, y: -22 }], '#0F172A', 6);

  // BFB Title Banner Symbol
  const bannerBg = createRectShape(-280, -56, 560, 112, '#0F172A', '#38BDF8', 6);
  const bannerTitle = createTextElementAt(-245, -24, 'MAKE YOUR OWN BFB INTRO!', '#FFFFFF', 36);

  // Swoosh Background Shape
  const skyBg = createRectShape(0, 0, 1280, 720, '#E0F2FE', 'none', 0);
  const hill = createOvalShape(-140, 470, 1560, 420, '#86EFAC', '#22C55E', 5);
  const starburst = createOvalShape(340, 60, 600, 600, '#BAE6FD', 'none', 0, 0.55);

  const makeSym = (
    name: string,
    tx: number,
    ty: number,
    sx = 1,
    sy = 1,
    rot = 0,
    alpha = 1
  ): FlaSymbolInstance => ({
    id: nextId('sym'),
    kind: 'symbol',
    libraryItemName: name,
    symbolType: 'graphic',
    loop: 'loop',
    firstFrame: 0,
    matrix: composeMatrix(tx, ty, sx, sy, rot),
    transformationPoint: { x: 0, y: 0 },
    alphaMultiplier: alpha,
  });

  return {
    id: nextId('proj'),
    name: 'BFB Intro Starter',
    width: 1280,
    height: 720,
    frameRate: 24,
    backgroundColor: '#E0F2FE',
    currentSceneIndex: 0,
    sourceFormat: 'BFB Starter FLA',
    lastModified: Date.now(),
    library: {
      HostBuddy: {
        kind: 'symbol',
        name: 'HostBuddy',
        itemType: 'graphic',
        timeline: {
          name: 'HostBuddy',
          layers: [
            {
              id: nextId('layer'),
              name: 'Face & Limbs',
              color: '#F59E0B',
              visible: true,
              locked: false,
              outline: false,
              layerType: 'normal',
              frames: [
                {
                  index: 0,
                  duration: 24,
                  tweenType: 'none',
                  acceleration: 0,
                  elements: [hostEyeL, hostEyeR, hostPupilL, hostPupilR, hostSmile, hostArmL, hostArmR, hostLegL, hostLegR],
                },
              ],
            },
            {
              id: nextId('layer'),
              name: 'Body',
              color: '#4F80FF',
              visible: true,
              locked: false,
              outline: false,
              layerType: 'normal',
              frames: [
                {
                  index: 0,
                  duration: 24,
                  tweenType: 'none',
                  acceleration: 0,
                  elements: [hostBody],
                },
              ],
            },
          ],
        },
      },
      CubeContestant: {
        kind: 'symbol',
        name: 'CubeContestant',
        itemType: 'graphic',
        timeline: {
          name: 'CubeContestant',
          layers: [
            {
              id: nextId('layer'),
              name: 'Character',
              color: '#4FD28E',
              visible: true,
              locked: false,
              outline: false,
              layerType: 'normal',
              frames: [
                {
                  index: 0,
                  duration: 12,
                  tweenType: 'none',
                  acceleration: 0,
                  elements: [cLegL, cLegR, cubeBody, cEyeL, cEyeR, cMouth],
                },
              ],
            },
          ],
        },
      },
      SunContestant: {
        kind: 'symbol',
        name: 'SunContestant',
        itemType: 'graphic',
        timeline: {
          name: 'SunContestant',
          layers: [
            {
              id: nextId('layer'),
              name: 'Character',
              color: '#F59E0B',
              visible: true,
              locked: false,
              outline: false,
              layerType: 'normal',
              frames: [
                {
                  index: 0,
                  duration: 12,
                  tweenType: 'none',
                  acceleration: 0,
                  elements: [sArmL, sArmR, cLegL, cLegR, sunBody, cEyeL, cEyeR, cMouth],
                },
              ],
            },
          ],
        },
      },
      BfbTitleCard: {
        kind: 'symbol',
        name: 'BfbTitleCard',
        itemType: 'graphic',
        timeline: {
          name: 'BfbTitleCard',
          layers: [
            {
              id: nextId('layer'),
              name: 'Title',
              color: '#38BDF8',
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
                  elements: [bannerBg, bannerTitle],
                },
              ],
            },
          ],
        },
      },
    },
    scenes: [
      {
        name: 'Scene 1',
        layers: [
          {
            id: nextId('layer'),
            name: 'Title Card',
            color: '#A855F7',
            visible: true,
            locked: false,
            outline: false,
            layerType: 'normal',
            frames: [
              {
                index: 0,
                duration: 24,
                tweenType: 'none',
                acceleration: 0,
                elements: [],
              },
              {
                index: 24,
                duration: 10,
                name: 'Title Pop',
                tweenType: 'motion',
                acceleration: 65,
                elements: [makeSym('BfbTitleCard', 640, -100, 0.4, 0.4, -6, 0)],
              },
              {
                index: 34,
                duration: 38,
                tweenType: 'none',
                acceleration: 0,
                elements: [makeSym('BfbTitleCard', 640, 125, 1, 1, 0, 1)],
              },
            ],
          },
          {
            id: nextId('layer'),
            name: 'Host',
            color: '#4F80FF',
            visible: true,
            locked: false,
            outline: false,
            layerType: 'normal',
            frames: [
              {
                index: 0,
                duration: 14,
                name: 'Drop In',
                tweenType: 'motion',
                acceleration: 60,
                elements: [makeSym('HostBuddy', 640, -180, 0.8, 1.2, 0)],
              },
              {
                index: 14,
                duration: 5,
                tweenType: 'motion',
                acceleration: 0,
                elements: [makeSym('HostBuddy', 640, 445, 1.22, 0.82, 0)],
              },
              {
                index: 19,
                duration: 53,
                tweenType: 'none',
                acceleration: 0,
                elements: [makeSym('HostBuddy', 640, 415, 1, 1, 0)],
              },
            ],
          },
          {
            id: nextId('layer'),
            name: 'Contestant Left',
            color: '#4FD28E',
            visible: true,
            locked: false,
            outline: false,
            layerType: 'normal',
            frames: [
              {
                index: 0,
                duration: 10,
                tweenType: 'none',
                acceleration: 0,
                elements: [],
              },
              {
                index: 10,
                duration: 12,
                name: 'Slide Left',
                tweenType: 'motion',
                acceleration: 65,
                elements: [makeSym('CubeContestant', -120, 480, 1, 1, -15)],
              },
              {
                index: 22,
                duration: 50,
                tweenType: 'none',
                acceleration: 0,
                elements: [makeSym('CubeContestant', 330, 470, 1, 1, 0)],
              },
            ],
          },
          {
            id: nextId('layer'),
            name: 'Contestant Right',
            color: '#F59E0B',
            visible: true,
            locked: false,
            outline: false,
            layerType: 'normal',
            frames: [
              {
                index: 0,
                duration: 14,
                tweenType: 'none',
                acceleration: 0,
                elements: [],
              },
              {
                index: 14,
                duration: 12,
                name: 'Slide Right',
                tweenType: 'motion',
                acceleration: 65,
                elements: [makeSym('SunContestant', 1420, 480, 1, 1, 15)],
              },
              {
                index: 26,
                duration: 46,
                tweenType: 'none',
                acceleration: 0,
                elements: [makeSym('SunContestant', 950, 465, 1, 1, 0)],
              },
            ],
          },
          {
            id: nextId('layer'),
            name: 'Background',
            color: '#64748B',
            visible: true,
            locked: true,
            outline: false,
            layerType: 'normal',
            frames: [
              {
                index: 0,
                duration: 72,
                tweenType: 'none',
                acceleration: 0,
                elements: [skyBg, starburst, hill],
              },
            ],
          },
        ],
      },
    ],
  };
}

export function createSampleBouncingBallProject(): FlaProject {
  const body = createOvalShape(-55, -55, 110, 110, '#2563EB', '#1E3A8A', 4);
  const highlight = createOvalShape(-32, -38, 28, 18, '#93C5FD', 'none', 0, 0.7);
  const leftEyeOpen = createOvalShape(-22, -16, 14, 18, '#FFFFFF', '#0F172A', 2);
  const rightEyeOpen = createOvalShape(8, -16, 14, 18, '#FFFFFF', '#0F172A', 2);
  const leftPupil = createOvalShape(-17, -10, 6, 8, '#0F172A', 'none', 0);
  const rightPupil = createOvalShape(13, -10, 6, 8, '#0F172A', 'none', 0);

  const leftEyeBlink = createStrokePolylineShape(
    [
      { x: -22, y: -7 },
      { x: -8, y: -7 },
    ],
    '#0F172A',
    3
  );
  const rightEyeBlink = createStrokePolylineShape(
    [
      { x: 8, y: -7 },
      { x: 22, y: -7 },
    ],
    '#0F172A',
    3
  );

  const shadowOval = createOvalShape(-55, -14, 110, 28, '#0F172A', 'none', 0, 0.28);

  const characterSymbolName = 'BouncyCharacter';
  const shadowSymbolName = 'GroundShadow';

  const makeBallInstance = (
    tx: number,
    ty: number,
    scaleX: number,
    scaleY: number,
    rot = 0
  ): FlaSymbolInstance => ({
    id: nextId('sym'),
    kind: 'symbol',
    libraryItemName: characterSymbolName,
    symbolType: 'graphic',
    loop: 'loop',
    firstFrame: 0,
    matrix: composeMatrix(tx, ty, scaleX, scaleY, rot),
    transformationPoint: { x: 0, y: 0 },
    alphaMultiplier: 1,
  });

  const makeShadowInstance = (tx: number, ty: number, scaleX: number, alpha: number): FlaSymbolInstance => ({
    id: nextId('sym'),
    kind: 'symbol',
    libraryItemName: shadowSymbolName,
    symbolType: 'graphic',
    loop: 'single frame',
    firstFrame: 0,
    matrix: composeMatrix(tx, ty, scaleX, 1, 0),
    transformationPoint: { x: 0, y: 0 },
    alphaMultiplier: alpha,
  });

  const floor = createRectShape(0, 520, 1280, 200, '#E2E8F0', 'none', 0);
  const titleText = createTextElementAt(64, 52, 'Classic Tween Bounce · Nested Eye Blink Symbol', '#334155', 22);

  return {
    id: nextId('proj'),
    name: 'Bouncing Character Sample',
    width: 1280,
    height: 720,
    frameRate: 24,
    backgroundColor: '#F8FAFC',
    currentSceneIndex: 0,
    sourceFormat: 'Sample FLA',
    lastModified: Date.now(),
    library: {
      [characterSymbolName]: {
        kind: 'symbol',
        name: characterSymbolName,
        itemType: 'graphic',
        timeline: {
          name: characterSymbolName,
          layers: [
            {
              id: nextId('layer'),
              name: 'Eyes',
              color: '#F59E0B',
              visible: true,
              locked: false,
              outline: false,
              layerType: 'normal',
              frames: [
                {
                  index: 0,
                  duration: 20,
                  tweenType: 'none',
                  acceleration: 0,
                  elements: [leftEyeOpen, rightEyeOpen, leftPupil, rightPupil],
                },
                {
                  index: 20,
                  duration: 4,
                  tweenType: 'none',
                  acceleration: 0,
                  elements: [leftEyeBlink, rightEyeBlink],
                },
              ],
            },
            {
              id: nextId('layer'),
              name: 'Body',
              color: '#4F80FF',
              visible: true,
              locked: false,
              outline: false,
              layerType: 'normal',
              frames: [
                {
                  index: 0,
                  duration: 24,
                  tweenType: 'none',
                  acceleration: 0,
                  elements: [body, highlight],
                },
              ],
            },
          ],
        },
      },
      [shadowSymbolName]: {
        kind: 'symbol',
        name: shadowSymbolName,
        itemType: 'graphic',
        timeline: {
          name: shadowSymbolName,
          layers: [
            {
              id: nextId('layer'),
              name: 'Shadow',
              color: '#64748B',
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
                  elements: [shadowOval],
                },
              ],
            },
          ],
        },
      },
    },
    scenes: [
      {
        name: 'Scene 1',
        layers: [
          {
            id: nextId('layer'),
            name: 'Title',
            color: '#94A3B8',
            visible: true,
            locked: false,
            outline: false,
            layerType: 'normal',
            frames: [
              {
                index: 0,
                duration: 48,
                tweenType: 'none',
                acceleration: 0,
                elements: [titleText],
              },
            ],
          },
          {
            id: nextId('layer'),
            name: 'Character',
            color: '#4F80FF',
            visible: true,
            locked: false,
            outline: false,
            layerType: 'normal',
            frames: [
              {
                index: 0,
                duration: 14,
                name: 'Air Apex',
                tweenType: 'motion',
                acceleration: -65,
                elements: [makeBallInstance(260, 180, 1, 1, -8)],
              },
              {
                index: 14,
                duration: 4,
                name: 'Squash',
                tweenType: 'motion',
                acceleration: 0,
                elements: [makeBallInstance(640, 495, 1.24, 0.76, 0)],
              },
              {
                index: 18,
                duration: 14,
                tweenType: 'motion',
                acceleration: 65,
                elements: [makeBallInstance(640, 470, 0.88, 1.16, 4)],
              },
              {
                index: 32,
                duration: 15,
                name: 'Bounce Peak',
                tweenType: 'motion',
                acceleration: -50,
                elements: [makeBallInstance(1020, 210, 1, 1, 12)],
              },
              {
                index: 47,
                duration: 1,
                tweenType: 'none',
                acceleration: 0,
                elements: [makeBallInstance(1020, 210, 1, 1, 12)],
              },
            ],
          },
          {
            id: nextId('layer'),
            name: 'Shadow',
            color: '#4FD28E',
            visible: true,
            locked: false,
            outline: false,
            layerType: 'normal',
            frames: [
              {
                index: 0,
                duration: 14,
                tweenType: 'motion',
                acceleration: -65,
                elements: [makeShadowInstance(260, 535, 0.5, 0.35)],
              },
              {
                index: 14,
                duration: 4,
                tweenType: 'motion',
                acceleration: 0,
                elements: [makeShadowInstance(640, 535, 1.25, 0.9)],
              },
              {
                index: 18,
                duration: 14,
                tweenType: 'motion',
                acceleration: 65,
                elements: [makeShadowInstance(640, 535, 0.9, 0.7)],
              },
              {
                index: 32,
                duration: 16,
                tweenType: 'none',
                acceleration: 0,
                elements: [makeShadowInstance(1020, 535, 0.55, 0.4)],
              },
            ],
          },
          {
            id: nextId('layer'),
            name: 'Ground',
            color: '#64748B',
            visible: true,
            locked: true,
            outline: false,
            layerType: 'normal',
            frames: [
              {
                index: 0,
                duration: 48,
                tweenType: 'none',
                acceleration: 0,
                elements: [floor],
              },
            ],
          },
        ],
      },
    ],
  };
}
