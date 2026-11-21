import type { FeatureContext, FeatureModule } from '../core/types';
import { upsertStyleElement } from '../core/native-compatibility';

const STYLE_ID = 'babel-helper-played-row';

/**
 * The segment that played last is marked as long as it is not the active one: going there makes
 * it active and Babel's own shading (grey, or green while playing) takes over. Active is Babel's
 * own mark, the one the website theme also reads: `border-orange-300` on its rows,
 * `data-babel-classic-active` on Classic/Tiling rows.
 *
 * In Tiling a row is washed with its speaker's colour (5% of `--babel-tiling-neon`, border 12%,
 * assets/tiling/editor.css); the played row gets the same colour twice as strong, and the hovered
 * row keeps its own highlight there as on every row. Babel's layout and Classic have no row
 * colour, so there it is a blue layer over the row's own background and a 1px ring.
 *
 * One rule keyed by the segment's annotation id, so a row React remounts keeps it without Helper
 * touching the row. The id is a quoted CSS string; annotation ids are UUIDs.
 */
export function playedRowCss(annotationId: string): string {
  const id = JSON.stringify(annotationId);
  return `:is(section[data-annotation-id=${id}]:not(.border-orange-300), [data-babel-classic-row="true"][data-annotation-id=${id}]:not([data-babel-classic-active="true"])) {
  background-image: linear-gradient(rgb(59 130 246 / 0.14), rgb(59 130 246 / 0.14)) !important;
  box-shadow: 0 0 0 1px rgb(59 130 246 / 0.6) !important;
}
[data-babel-tiling] .babel-tiling-pane tr[data-babel-classic-row][data-annotation-id=${id}]:not([data-babel-classic-active="true"]) {
  background-image: none !important;
  box-shadow: none !important;
  border-bottom-color: color-mix(in oklch, var(--babel-tiling-neon) 24%, var(--babel-tiling-row, transparent)) !important;
}
[data-babel-tiling] .babel-tiling-pane tr[data-babel-classic-row][data-annotation-id=${id}]:not(:hover):not([data-babel-classic-active="true"]) {
  background-color: color-mix(in oklch, var(--babel-tiling-neon) 10%, var(--babel-tiling-row, transparent)) !important;
}`;
}

/** The segment playback was last in stays shaded until it is the active segment again. */
export function createPlayedRowHighlightFeature(): FeatureModule {
  let shown = '';
  function render(annotationId: string | null): void {
    const css = annotationId ? playedRowCss(annotationId) : '';
    if (css === shown) return;
    shown = css;
    if (css) upsertStyleElement(STYLE_ID, css);
    else document.getElementById(STYLE_ID)?.remove();
  }
  function enable(ctx: FeatureContext): void {
    // Row tracking reports every row it remembers as the one playback is in (src/site/row-time.ts).
    ctx.helper.playedRowChanged = render;
    render(ctx.helper.state.lastPlaybackRowIdentity?.annotationId ?? null);
  }
  function disable(ctx: FeatureContext): void {
    delete ctx.helper.playedRowChanged;
    render(null);
  }
  return { id: 'played-row-highlight', activate: enable, onLoaded: enable, deactivate: disable, stop: disable };
}
