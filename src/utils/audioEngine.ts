import type { FlaLibraryItem, FlaSoundItem, FlaTimeline } from '../types/fla';
import { resolveLibraryItem } from './canvasRenderer';

const activeAudios = new Set<HTMLAudioElement>();
const activeBySoundName = new Map<string, Set<HTMLAudioElement>>();

function trackAudio(key: string, audio: HTMLAudioElement) {
  activeAudios.add(audio);
  let set = activeBySoundName.get(key);
  if (!set) {
    set = new Set();
    activeBySoundName.set(key, set);
  }
  set.add(audio);

  const cleanup = () => {
    activeAudios.delete(audio);
    activeBySoundName.get(key)?.delete(audio);
  };
  audio.addEventListener('ended', cleanup, { once: true });
  audio.addEventListener('error', cleanup, { once: true });
}

export function stopAllAudio() {
  for (const audio of activeAudios) {
    try {
      audio.pause();
      audio.currentTime = 0;
    } catch {
      // ignore
    }
  }
  activeAudios.clear();
  activeBySoundName.clear();
}

export function stopSoundByKey(key: string) {
  const set = activeBySoundName.get(key);
  if (!set) return;
  for (const audio of set) {
    try {
      audio.pause();
      audio.currentTime = 0;
    } catch {
      // ignore
    }
    activeAudios.delete(audio);
  }
  activeBySoundName.delete(key);
}

export function playSoundItem(item: FlaSoundItem, volume = 0.85): boolean {
  if (!item.dataUrl) return false;
  try {
    const audio = new Audio(item.dataUrl);
    audio.volume = Math.max(0, Math.min(1, volume));
    trackAudio(item.name.toLowerCase(), audio);
    void audio.play().catch(() => {
      // Autoplay policies may block until user interaction; silently ignore
    });
    return true;
  } catch {
    return false;
  }
}

export function triggerTimelineFrameAudio(
  timeline: FlaTimeline,
  frameIndex: number,
  library: Record<string, FlaLibraryItem>,
  muted: boolean
) {
  if (muted) return;

  for (const layer of timeline.layers) {
    for (const frame of layer.frames) {
      if (frame.index !== frameIndex || !frame.soundName) continue;

      const resolved = resolveLibraryItem(library, frame.soundName);
      if (!resolved || resolved.kind !== 'sound') continue;
      const key = resolved.name.toLowerCase();

      if (frame.soundSync === 'stop') {
        stopSoundByKey(key);
        continue;
      }

      // 'start' or 'stream' avoids overlapping duplicates if already playing
      if (frame.soundSync === 'start' || frame.soundSync === 'stream') {
        const existing = activeBySoundName.get(key);
        if (existing && existing.size > 0) continue;
      }

      playSoundItem(resolved);
    }
  }
}
