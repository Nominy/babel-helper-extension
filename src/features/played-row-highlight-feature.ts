import type { FeatureContext, FeatureModule } from '../core/types';
import { upsertStyleElement } from '../core/native-compatibility';

const STYLE_ID = 'babel-helper-played-row';

/**
 * The segment that played last, shaded the way Babel shades its active segment (a fill and a 1px
 * ring; grey, or green while playing) but in blue, as long as it is not the active one: going
 * there makes it active and Babel's own shading takes over. Active is Babel's own mark, the one
 * the website theme also reads: `border-orange-300` on its rows, `data-babel-classic-active` on
 * Classic/Tiling rows. The fill is a layer over the row's own background, so Tiling's lane tint
 * and the website theme stay visible under it.
 *
 * One rule keyed by the segment's annotation id, so a row React remounts keeps it without Helper
 * touching the row. The id is a quoted CSS string; annotation ids are UUIDs.
 */
export function playedRowCss(annotationId: string): string {
  const id = JSON.stringify(annotationId);
  return `:is(section[data-annotation-id=${id}]:not(.border-orange-300), [data-babel-classic-row="true"][data-annotation-id=${id}]:not([data-babel-classic-active="true"])) {
  background-image: linear-gradient(rgb(59 130 246 / 0.14), rgb(59 130 246 / 0.14)) !important;
  box-shadow: 0 0 0 1px rgb(59 130 246 / 0.6) !important;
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
