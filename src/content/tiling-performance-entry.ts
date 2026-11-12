import { errorMessage } from '../core/error-message';
import { createClassicEditorAdapter } from './classic-editor';
import { registerEditorAdapter } from './editor-mode-adapter';
import { reportCompatibilityFailure } from '../ui/native-automation-failure';

try {
  registerEditorAdapter('tiling', (report, nativeRequire) => createClassicEditorAdapter(report, nativeRequire, 'tiling'));
} catch (error) {
  reportCompatibilityFailure('Tiling rendering hooks', errorMessage(error),
    'Tiling editor stopped working.');
}
