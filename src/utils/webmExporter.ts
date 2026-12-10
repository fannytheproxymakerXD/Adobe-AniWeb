import { ArrayBufferTarget, Muxer } from 'webm-muxer';
import type { FlaProject, FlaTimeline, RenderQuality } from '../types/fla';
import {
  preloadLibraryImages,
  renderProjectFrame,
  resolveLibraryItem,
} from './canvasRenderer';
import { getTimelineTotalFrames } from './timelineEngine';

export interface WebmExportOptions {
  project: FlaProject;
  scene: FlaTimeline;
  quality?: RenderQuality;
  onProgress?: (current: number, total: number) => void;
  isCancelled?: () => boolean;
}

export interface WebmExportResult {
  blob: Blob;
  frames: number;
  durationSec: number;
  usedWebCodecs: boolean;
}

interface SoundTrigger {
  timeSec: number;
  dataUrl: string;
}

function collectSceneSounds(scene: FlaTimeline, project: FlaProject, fps: number): SoundTrigger[] {
  const events: SoundTrigger[] = [];
  for (const layer of scene.layers) {
    for (const frame of layer.frames) {
      if (!frame.soundName || frame.soundSync === 'stop') continue;
      const resolved = resolveLibraryItem(project.library, frame.soundName);
      if (resolved?.kind === 'sound' && resolved.dataUrl) {
        events.push({ timeSec: frame.index / fps, dataUrl: resolved.dataUrl });
      }
    }
  }
  return events;
}

async function renderOfflineAudioMix(
  soundEvents: SoundTrigger[],
  durationSec: number,
  sampleRate = 48000
): Promise<AudioBuffer | null> {
  if (soundEvents.length === 0 || typeof OfflineAudioContext === 'undefined') return null;
  try {
    const tempCtx = new OfflineAudioContext(2, 1, sampleRate);
    const decoded = new Map<string, AudioBuffer>();
    const uniqueUrls = Array.from(new Set(soundEvents.map((s) => s.dataUrl)));

    await Promise.all(
      uniqueUrls.map(async (url) => {
        try {
          const res = await fetch(url);
          const ab = await res.arrayBuffer();
          const buf = await tempCtx.decodeAudioData(ab);
          decoded.set(url, buf);
        } catch {
          // ignore unreadable sound clip
        }
      })
    );

    if (decoded.size === 0) return null;

    const totalSamples = Math.max(1, Math.ceil(durationSec * sampleRate));
    const offline = new OfflineAudioContext(2, totalSamples, sampleRate);
    for (const ev of soundEvents) {
      const buf = decoded.get(ev.dataUrl);
      if (!buf) continue;
      const src = offline.createBufferSource();
      src.buffer = buf;
      src.connect(offline.destination);
      src.start(Math.max(0, ev.timeSec));
    }
    return await offline.startRendering();
  } catch {
    return null;
  }
}

async function exportWithWebCodecs(options: WebmExportOptions): Promise<WebmExportResult | null> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    return null;
  }

  const { project, scene, onProgress, isCancelled } = options;
  const totalFrames = Math.max(1, getTimelineTotalFrames(scene));
  const fps = Math.max(1, project.frameRate);
  const durationSec = totalFrames / fps;

  // VP8/VP9 require even pixel dimensions
  const width = Math.max(2, project.width & ~1);
  const height = Math.max(2, project.height & ~1);

  const codecCandidates: Array<{ webCodecs: string; muxer: string }> = [
    { webCodecs: 'vp8', muxer: 'V_VP8' },
    { webCodecs: 'vp09.00.10.08', muxer: 'V_VP9' },
  ];

  let chosenCodec: { webCodecs: string; muxer: string } | null = null;
  for (const cand of codecCandidates) {
    try {
      const support = await VideoEncoder.isConfigSupported({
        codec: cand.webCodecs,
        width,
        height,
        bitrate: 8_000_000,
        framerate: fps,
      });
      if (support.supported) {
        chosenCodec = cand;
        break;
      }
    } catch {
      // try next codec
    }
  }

  if (!chosenCodec) return null;

  const soundEvents = collectSceneSounds(scene, project, fps);
  let audioBuffer: AudioBuffer | null = null;
  let audioSupported = false;

  if (soundEvents.length > 0 && typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined') {
    try {
      const aSupport = await AudioEncoder.isConfigSupported({
        codec: 'opus',
        numberOfChannels: 2,
        sampleRate: 48000,
        bitrate: 128_000,
      });
      if (aSupport.supported) {
        audioBuffer = await renderOfflineAudioMix(soundEvents, durationSec, 48000);
        audioSupported = Boolean(audioBuffer);
      }
    } catch {
      audioSupported = false;
    }
  }

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: {
      codec: chosenCodec.muxer,
      width,
      height,
      frameRate: fps,
    },
    audio: audioSupported
      ? {
          codec: 'A_OPUS',
          numberOfChannels: 2,
          sampleRate: 48000,
        }
      : undefined,
    firstTimestampBehavior: 'offset',
  });

  let encoderError: Error | null = null;
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error('VideoEncoder error');
    },
  });

  videoEncoder.configure({
    codec: chosenCodec.webCodecs,
    width,
    height,
    bitrate: 8_000_000,
    framerate: fps,
    latencyMode: 'realtime',
  });

  let audioEncoder: AudioEncoder | null = null;
  if (audioSupported && audioBuffer) {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (err) => {
        encoderError = err instanceof Error ? err : new Error('AudioEncoder error');
      },
    });
    audioEncoder.configure({
      codec: 'opus',
      numberOfChannels: 2,
      sampleRate: 48000,
      bitrate: 128_000,
    });
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    videoEncoder.close();
    audioEncoder?.close();
    throw new Error('Canvas 2D context unavailable');
  }

  const frameDurationUs = Math.round(1_000_000 / fps);
  const keyFrameInterval = Math.max(15, Math.round(fps * 2));
  const renderQuality: RenderQuality = options.quality ?? 'high';

  try {
    // Encode faster-than-realtime audio chunks first (usually < 20ms total)
    if (audioEncoder && audioBuffer) {
      const ch0 = audioBuffer.getChannelData(0);
      const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0;
      const totalSamples = audioBuffer.length;
      const chunkSize = 960 * 4; // 80ms @ 48kHz
      for (let offset = 0; offset < totalSamples; offset += chunkSize) {
        if (isCancelled?.()) return null;
        if (encoderError) throw encoderError;
        const len = Math.min(chunkSize, totalSamples - offset);
        const planar = new Float32Array(len * 2);
        planar.set(ch0.subarray(offset, offset + len), 0);
        planar.set(ch1.subarray(offset, offset + len), len);
        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate: 48000,
          numberOfFrames: len,
          numberOfChannels: 2,
          timestamp: Math.round((offset / 48000) * 1_000_000),
          data: planar,
        });
        audioEncoder.encode(audioData);
        audioData.close();
      }
      await audioEncoder.flush();
      audioEncoder.close();
      audioEncoder = null;
    }

    // Encode all video frames back-to-back without artificial FPS sleep
    for (let f = 0; f < totalFrames; f++) {
      if (isCancelled?.()) return null;
      if (encoderError) throw encoderError;

      renderProjectFrame(ctx, project, scene, f, {
        showBackground: true,
        showGuides: false,
        quality: renderQuality,
      });

      const timestampUs = Math.round((f * 1_000_000) / fps);
      const frame = new VideoFrame(canvas, {
        timestamp: timestampUs,
        duration: frameDurationUs,
      });

      videoEncoder.encode(frame, { keyFrame: f % keyFrameInterval === 0 });
      frame.close();

      onProgress?.(f + 1, totalFrames);

      // Keep UI responsive & bound encoder queue without sleeping full frame durations
      if (videoEncoder.encodeQueueSize >= 8) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      } else if ((f & 7) === 7) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }
    }

    await videoEncoder.flush();
    if (encoderError) throw encoderError;
    muxer.finalize();

    const buffer = muxer.target.buffer;
    if (!buffer || buffer.byteLength === 0) {
      throw new Error('Muxed WebM buffer was empty');
    }

    return {
      blob: new Blob([buffer], { type: 'video/webm' }),
      frames: totalFrames,
      durationSec,
      usedWebCodecs: true,
    };
  } finally {
    try {
      if (videoEncoder.state !== 'closed') videoEncoder.close();
    } catch {
      // ignore
    }
    try {
      if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close();
    } catch {
      // ignore
    }
  }
}

async function exportWithMediaRecorder(options: WebmExportOptions): Promise<WebmExportResult | null> {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('WebM video export is not supported in this browser.');
  }

  const { project, scene, onProgress, isCancelled } = options;
  const totalFrames = Math.max(1, getTimelineTotalFrames(scene));
  const fps = Math.max(1, project.frameRate);
  const frameDurationMs = 1000 / fps;
  const renderQuality: RenderQuality = options.quality ?? 'high';

  let hiddenCanvas: HTMLCanvasElement | null = null;
  let stream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;

  try {
    const canvas = document.createElement('canvas');
    canvas.width = project.width;
    canvas.height = project.height;
    canvas.style.position = 'fixed';
    canvas.style.left = '-99999px';
    canvas.style.top = '-99999px';
    canvas.style.opacity = '0';
    canvas.style.pointerEvents = 'none';
    document.body.appendChild(canvas);
    hiddenCanvas = canvas;

    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    const canvasStream = canvas.captureStream(fps);
    const combinedTracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
    const videoTrack = combinedTracks[0] as
      | (MediaStreamTrack & { requestFrame?: () => void })
      | undefined;

    const soundEvents = collectSceneSounds(scene, project, fps);
    if (soundEvents.length > 0 && typeof AudioContext !== 'undefined') {
      try {
        audioCtx = new AudioContext();
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume().catch(() => {});
        }
        const decoded = new Map<string, AudioBuffer>();
        const uniqueUrls = Array.from(new Set(soundEvents.map((s) => s.dataUrl)));
        await Promise.all(
          uniqueUrls.map(async (url) => {
            try {
              const res = await fetch(url);
              const ab = await res.arrayBuffer();
              if (audioCtx) {
                decoded.set(url, await audioCtx.decodeAudioData(ab));
              }
            } catch {
              // ignore
            }
          })
        );
        if (decoded.size > 0 && audioCtx) {
          const dest = audioCtx.createMediaStreamDestination();
          const baseTime = audioCtx.currentTime + 0.05;
          for (const ev of soundEvents) {
            const buf = decoded.get(ev.dataUrl);
            if (!buf) continue;
            const src = audioCtx.createBufferSource();
            src.buffer = buf;
            src.connect(dest);
            src.start(baseTime + ev.timeSec);
          }
          combinedTracks.push(...dest.stream.getAudioTracks());
        }
      } catch {
        // continue video-only
      }
    }

    stream = new MediaStream(combinedTracks);
    const hasAudio = stream.getAudioTracks().length > 0;
    const candidateTypes = hasAudio
      ? [
          'video/webm;codecs=vp8,opus',
          'video/webm;codecs=vp9,opus',
          'video/webm;codecs=vp8',
          'video/webm',
        ]
      : ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm'];
    const mimeType = candidateTypes.find((t) => MediaRecorder.isTypeSupported(t));

    const recorder = new MediaRecorder(
      stream,
      mimeType
        ? { mimeType, videoBitsPerSecond: 8_000_000 }
        : { videoBitsPerSecond: 8_000_000 }
    );
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const done = new Promise<Blob>((resolve, reject) => {
      recorder.onerror = () => reject(new Error('MediaRecorder encoding failed'));
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType || 'video/webm' }));
    });

    renderProjectFrame(ctx, project, scene, 0, {
      showBackground: true,
      showGuides: false,
      quality: renderQuality,
    });
    videoTrack?.requestFrame?.();

    recorder.start(200);
    const startTime = performance.now();

    for (let f = 0; f < totalFrames; f++) {
      if (isCancelled?.()) {
        if (recorder.state !== 'inactive') recorder.stop();
        await done.catch(() => {});
        return null;
      }
      if (f > 0) {
        renderProjectFrame(ctx, project, scene, f, {
          showBackground: true,
          showGuides: false,
          quality: renderQuality,
        });
        videoTrack?.requestFrame?.();
      }
      onProgress?.(f + 1, totalFrames);
      const nextTarget = startTime + (f + 1) * frameDurationMs;
      const waitMs = Math.max(4, nextTarget - performance.now());
      await new Promise((r) => window.setTimeout(r, waitMs));
    }

    await new Promise((r) => window.setTimeout(r, Math.max(120, frameDurationMs)));
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    const blob = await done;
    if (!blob || blob.size === 0) {
      throw new Error('Recorded WebM was empty');
    }

    return {
      blob,
      frames: totalFrames,
      durationSec: totalFrames / fps,
      usedWebCodecs: false,
    };
  } finally {
    if (stream) {
      for (const tr of stream.getTracks()) {
        try {
          tr.stop();
        } catch {
          // ignore
        }
      }
    }
    if (audioCtx) {
      await audioCtx.close().catch(() => {});
    }
    if (hiddenCanvas && hiddenCanvas.parentNode) {
      hiddenCanvas.parentNode.removeChild(hiddenCanvas);
    }
  }
}

export async function exportTimelineToWebm(
  options: WebmExportOptions
): Promise<WebmExportResult | null> {
  await preloadLibraryImages(options.project.library);
  if (options.isCancelled?.()) return null;

  try {
    const fastResult = await exportWithWebCodecs(options);
    if (fastResult || options.isCancelled?.()) {
      return fastResult;
    }
  } catch {
    // Fall back to MediaRecorder if WebCodecs rejects a specific configuration
  }

  return exportWithMediaRecorder(options);
}
