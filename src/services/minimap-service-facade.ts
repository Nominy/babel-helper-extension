import type { MinimapService } from '../core/service-contracts';

type MinimapServiceHelper = {
  bindMinimap?: () => void;
  clearMinimap?: () => void;
};

export function createMinimapServiceFacade(helper: MinimapServiceHelper): MinimapService {
  return {
    bindMinimap() {
      helper.bindMinimap?.();
    },
    clearMinimap() {
      helper.clearMinimap?.();
    }
  };
}
