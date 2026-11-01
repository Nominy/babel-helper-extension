import { errorMessage } from '../core/error-message';
import { installNativeRenderPerformance } from './native-render-performance';
import { reportCompatibilityFailure } from '../ui/native-automation-failure';
import { createNativeEditorAdapter } from './native-render-editor';
import { selectEditorAdapterFactory } from './editor-mode-adapter';
import { getActiveEditorMode } from '../core/editor-mode';

function reportFailure(boundary: string, reason: string): void {
  const mode = {
    native: 'Native',
    classic: 'Classic',
    'split-horizontal': 'Split (horizontal)',
    'split-vertical': 'Split (vertical)'
  }[getActiveEditorMode() ?? 'native'];
  reportCompatibilityFailure(`${mode} ${boundary.replace(/-/g, ' ')}`, reason,
    mode === 'Native' ? 'The editor stopped working.' : `${mode} editor stopped working.`);
}

try {
  installNativeRenderPerformance({
    adapterFactory: (report, nativeRequire) => selectEditorAdapterFactory(createNativeEditorAdapter)(report, nativeRequire),
    // Only 'unsupported' is a compatibility failure; 'fallback' keeps Babel's own path for this data.
    onStatus({ boundary, state, reason }) {
      if (state === 'unsupported') {
        reportFailure(boundary, reason || 'The required native boundary is unavailable');
      }
    }
  });
} catch (error) {
  reportFailure('rendering hooks', errorMessage(error));
}
