import { existsSync } from 'node:fs';

const classicInputs = ['src/classic/classic-editor.generated.ts', 'assets/classic/editor.css', 'assets/classic/capture-integrity.json'];
export const CLASSIC_RESOURCE = 'dist/classic/*';

export function missingClassicInputs() {
  return classicInputs.filter(file => !existsSync(new URL(`../${file}`, import.meta.url)));
}
