import { createClassicEditorAdapter } from './classic-editor';
import { registerEditorAdapter } from './editor-mode-adapter';
import { reportCompatibilityFailure } from '../ui/native-automation-failure';

try {
  registerEditorAdapter('classic', (report, nativeRequire) => createClassicEditorAdapter(report, nativeRequire, 'classic'));
} catch (error) {
  reportCompatibilityFailure('Classic rendering hooks', error instanceof Error ? error.message : String(error),
    'Classic editor stopped working.');
}
