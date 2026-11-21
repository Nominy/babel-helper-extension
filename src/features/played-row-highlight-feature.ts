import type { FeatureContext, FeatureModule } from '../core/types';
import { upsertStyleElement } from '../core/native-compatibility';

const STYLE_ID = 'babel-helper-played-row';

/**
 * Each speaker's last played segment (the one playback is in for that speaker or, between their
 * segments, the one that played last) is marked as long as it is not the active segment: going
 * there makes it active and Babel's own shading (grey, or green while playing) takes over. Active
 * is Babel's own mark, the one the website theme also reads: `border-orange-300` on its rows,
 * `data-babel-classic-active` on Classic/Tiling rows.
 *
 * In Tiling a row is washed with its speaker's colour (5% of `--babel-tiling-neon`, border 12%,
 * assets/tiling/editor.css); a played row gets the same colour at 20% (border 40%). Twice the
 * wash, 10%, was tried on a real task and could not be told from its neighbours. The hovered
 * row keeps its own highlight there as on every row. Babel's layout and Classic have no row
 * colour, so there it is a blue layer over the row's own background and a 1px ring.
 *
 * Rules keyed by annotation id, so a row React remounts keeps its mark without Helper touching
 * the row. Ids are quoted CSS strings; annotation ids are UUIDs.
 */
export function playedRowsCss(annotationIds: readonly string[]): string {
  if (!annotationIds.length) return '';
  const rows = (prefix: string, suffix: string) =>
    annotationIds.map(id => `${prefix}[data-annotation-id=${JSON.stringify(id)}]${suffix}`).join(',\n');
  const tiling = '[data-babel-tiling] .babel-tiling-pane tr[data-babel-classic-row]';
  return `${rows('section', ':not(.border-orange-300)')},
${rows('[data-babel-classic-row="true"]', ':not([data-babel-classic-active="true"])')} {
  background-image: linear-gradient(rgb(59 130 246 / 0.14), rgb(59 130 246 / 0.14)) !important;
  box-shadow: 0 0 0 1px rgb(59 130 246 / 0.6) !important;
}
${rows(tiling, ':not([data-babel-classic-active="true"])')} {
  background-image: none !important;
  box-shadow: none !important;
  border-bottom-color: color-mix(in oklch, var(--babel-tiling-neon) 40%, var(--babel-tiling-row, transparent)) !important;
}
${rows(tiling, ':not(:hover):not([data-babel-classic-active="true"])')} {
  background-color: color-mix(in oklch, var(--babel-tiling-neon) 20%, var(--babel-tiling-row, transparent)) !important;
}`;
}

/** Each speaker's last played segment stays shaded until it is the active segment. */
export function createPlayedRowHighlightFeature(): FeatureModule {
  let shown = '';
  function render(annotationIds: readonly string[]): void {
    const css = playedRowsCss(annotationIds);
    if (css === shown) return;
    shown = css;
    if (css) upsertStyleElement(STYLE_ID, css);
    else document.getElementById(STYLE_ID)?.remove();
  }
  function enable(ctx: FeatureContext): void {
    // Row tracking reports every playback sample's rows (src/features/playback-row-tracking.ts).
    ctx.helper.playedRowsChanged = render;
  }
  function disable(ctx: FeatureContext): void {
    delete ctx.helper.playedRowsChanged;
    render([]);
  }
  return { id: 'played-row-highlight', activate: enable, onLoaded: enable, deactivate: disable, stop: disable };
}
