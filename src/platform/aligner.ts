import type { SubtitleCue } from '../shared/types';

/**
 * Extension point for timeline alignment strategies.
 * Phase 1 uses source caption track timing + heuristic ASR pause tail clamping.
 * Phase 2 (optional) can plug in Chrome tabCapture + Offscreen VAD/Forced-Alignment
 * without touching the parser, LLM provider, or player overlay modules.
 */
export interface TimelineAligner {
  readonly mode: 'caption_track' | 'tab_audio_vad';
  refineCues(cues: SubtitleCue[]): Promise<SubtitleCue[]>;
}

export class CaptionTrackAligner implements TimelineAligner {
  public readonly mode = 'caption_track' as const;

  public async refineCues(cues: SubtitleCue[]): Promise<SubtitleCue[]> {
    return cues;
  }
}
