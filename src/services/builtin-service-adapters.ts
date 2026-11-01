import { installLegacyRegistration, installLegacyServiceProvider } from '../core/legacy-service-provider';
import type { FeatureContext } from '../core/types';
import type { Scope } from '../mod-platform/scope';
import { registerHotkeysHelpService } from '../features/hotkeys-help-feature';
import { registerMagnifierService } from '../features/magnifier-feature';
import { registerMinimapService } from '../features/minimap-feature';
import { createMinimapServiceFacade } from './minimap-service-facade';
import { registerRowService } from './row-service';
import { createRowServiceFacade } from './row-service-facade';
import { registerTimelineSelectionService } from './timeline-selection-service';
import { registerTimestampEditService } from '../features/timestamp-edit-feature';
import { registerWaveformScaleService } from '../features/waveform-scale-feature';

export type SessionServiceScopes = Scope[];

export function installRowServiceProvider(ctx: FeatureContext): Scope {
  return installLegacyServiceProvider(
    ctx,
    'rows',
    () => registerRowService(ctx.helper),
    () => createRowServiceFacade(ctx.helper),
    ['unbindRowTracking']
  );
}

export function installHotkeysHelpServiceProvider(ctx: FeatureContext): Scope {
  return installLegacyRegistration(ctx, 'hotkeysHelp', () => registerHotkeysHelpService(ctx.helper));
}

export function installTimelineSelectionServiceProvider(ctx: FeatureContext): Scope {
  return installLegacyRegistration(
    ctx,
    'timelineSelection',
    () => registerTimelineSelectionService(ctx.helper),
    ['clearCutPreview', 'unbindCutPreview', 'unbindNativeTimelineDoubleClickBlocker', 'unbindZoomPersistence']
  );
}

export function installTimestampEditServiceProvider(ctx: FeatureContext): Scope {
  return installLegacyRegistration(ctx, 'timestampEdit', () => registerTimestampEditService(ctx.helper));
}

export function installWaveformScaleServiceProvider(ctx: FeatureContext): Scope {
  return installLegacyRegistration(
    ctx,
    'waveformScale',
    () => registerWaveformScaleService(ctx.helper),
    ['unbindWaveformScaleUnlock']
  );
}

export function installMagnifierServiceProvider(ctx: FeatureContext): Scope {
  return installLegacyRegistration(
    ctx,
    'magnifier',
    () => registerMagnifierService(ctx.helper),
    ['clearMagnifier', 'unbindMagnifier']
  );
}

export function installMinimapServiceProvider(ctx: FeatureContext): Scope {
  return installLegacyServiceProvider(
    ctx,
    'minimap',
    () => registerMinimapService(ctx.helper),
    () => createMinimapServiceFacade(ctx.helper),
    ['clearMinimap', 'unbindMinimap']
  );
}

export async function disposeSessionServiceScopes(
  scopes: SessionServiceScopes,
  reason = 'session-services-dispose'
): Promise<void> {
  const errors: unknown[] = [];
  for (let index = scopes.length - 1; index >= 0; index -= 1) {
    try {
      await scopes[index].dispose(reason);
    } catch (error: unknown) {
      errors.push(error);
    }
  }
  scopes.length = 0;
  if (errors.length) {
    throw errors[0];
  }
}
