import { missingClassicInputs } from '../../scripts/classic-inputs.mjs';

const missing = missingClassicInputs();
export const classicTestOptions = { skip: missing.length > 0 && `Local-only Classic capture required; missing: ${missing.join(', ')}` };
