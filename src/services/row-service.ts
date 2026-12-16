import { createRowSiteApi } from '../site/rows';
import { createRowTimeApi } from '../site/row-time';
import { createPlaybackSiteApi } from '../site/playback';
import { registerGhostCursor } from '../features/ghost-cursor';
import { registerRowProgressScroll } from '../features/row-progress-scroll';
import { registerSpeakerWorkflow } from '../features/speaker-workflow';
import { registerRowActions } from '../features/row-actions-feature';
import { registerTextMove } from '../features/text-move-feature';
import { registerFocusToggle } from '../features/focus-toggle-feature';

export type RowModules = {
  time: ReturnType<typeof createRowTimeApi>;
  playback: ReturnType<typeof createPlaybackSiteApi>;
  cursor: ReturnType<typeof registerGhostCursor>;
  speaker: ReturnType<typeof registerSpeakerWorkflow>;
};

// This is the composition root. Modules share per-session API references;
// callbacks resolve their dependencies when invoked, after registration completes.
export function registerRowService(helper: any) {
  if (helper.__rowsRegistered) {
    return;
  }
  helper.__rowsRegistered = true;
  const api = {} as RowModules;
  createRowSiteApi(helper, api);
  api.time = createRowTimeApi(helper);
  api.playback = createPlaybackSiteApi(helper);
  api.cursor = registerGhostCursor(helper, api);
  registerRowProgressScroll(helper, api);
  api.speaker = registerSpeakerWorkflow(helper, api);
  registerRowActions(helper, api);
  registerTextMove(helper);
  registerFocusToggle(helper, api);
}
