import type { EditorControl } from '../site/editor-control';

export interface RowService {
  getTranscriptRows(): HTMLElement[];
  getCurrentActionRow(options?: { allowFallback?: boolean }): HTMLElement | null;
  getRowIdentity(row: HTMLElement): RowIdentity | null;
  findRowByIdentity(identity: RowIdentity): HTMLElement | null;
  getRowEditor(row: HTMLElement): EditorControl | null;
  getRowTextValue(row: HTMLElement): string;
}

export interface RowIdentity {
  reviewActionId?: string;
  annotationId: string | null;
  processedRecordingId: string | null;
  trackLabel: string;
  speakerKey: string;
  isActive: boolean;
  startText: string;
  endText: string;
  startSeconds?: number | null;
  endSeconds?: number | null;
}

export interface MinimapService {
  bindMinimap(): void;
  unbindMinimap(): void;
  clearMinimap(): void;
}

/** Services features read from `ctx.services`; other session registrations own only a scope. */
export interface BuiltinServiceMap {
  rows: RowService;
  minimap: MinimapService;
}

export const BUILTIN_SERVICE_KEYS = [
  'rows',
  'minimap'
] as const satisfies readonly (keyof BuiltinServiceMap)[];
