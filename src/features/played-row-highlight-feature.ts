import type { FeatureContext, FeatureModule } from '../core/types';
import { upsertStyleElement } from '../core/native-compatibility';

const STYLE_ID = 'babel-helper-played-row';
const DEFAULT_COLOR = '#f59e0b';
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/**
 * The outline of the segment that played last, while the caret is not in it. One rule keyed by
 * the segment's annotation id, so a row React remounts (or Classic re-renders) keeps it without
 * Helper touching the row. The id is a quoted CSS string; annotation ids are UUIDs.
 */
export function playedRowCss(annotationId: string, color: string): string {
  const id = JSON.stringify(annotationId);
  return `:is(section[data-annotation-id=${id}], [data-babel-classic-row="true"][data-annotation-id=${id}]):not(:focus-within) {
  outline: 2px solid ${color} !important;
  outline-offset: -2px;
}`;
}

/** The segment playback was last in stays outlined in the ghost cursor's colour, so it is easy to find again. */
export function createPlayedRowHighlightFeature(): FeatureModule {
  let shown = '';
  function render(ctx: FeatureContext, annotationId: string | null): void {
    const configured: unknown = ctx.helper.settings?.ghostCursor?.color;
    const color = typeof configured === 'string' && HEX_COLOR.test(configured) ? configured : DEFAULT_COLOR;
    const css = annotationId ? playedRowCss(annotationId, color) : '';
    if (css === shown) return;
    shown = css;
    if (css) upsertStyleElement(STYLE_ID, css);
    else document.getElementById(STYLE_ID)?.remove();
  }
  function enable(ctx: FeatureContext): void {
    // Row tracking reports every row it remembers as the one playback is in (src/site/row-time.ts).
    ctx.helper.playedRowChanged = (annotationId: string | null) => render(ctx, annotationId);
    render(ctx, ctx.helper.state.lastPlaybackRowIdentity?.annotationId ?? null);
  }
  function disable(ctx: FeatureContext): void {
    delete ctx.helper.playedRowChanged;
    render(ctx, null);
  }
  return { id: 'played-row-highlight', activate: enable, onLoaded: enable, deactivate: disable, stop: disable };
}
