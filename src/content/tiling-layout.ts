import { createClassicScrollPolicy, type ClassicScrollPolicy } from './classic-scroll';
import { TILING_LAYOUT_EVENT } from '../core/tiling-layout';
import { getClassicTranscriptScrollTop, scrollTranscriptTo } from '../services/transcript-scroll';
import { flushBabelClassicInputs } from '@nominy/babel-babel-runtime';
import { babelComparisonTracks, type BabelComparisonRecording } from '../core/babel-editor-contract';

export type TilingTrack = { id: string; label: string };
export type TilingOrderedRow = {
  turn?: { id: string; processedRecordingId: string };
  ghost?: { processedRecordingId: string; segmentInfo: { annotationId: string } };
  index?: number;
};
export type TilingDirection = 'row' | 'column';
export type TilingLeaf = { trackId: string };
export type TilingSplit = { direction: TilingDirection; children: TilingNode[]; sizes: number[] };
export type TilingNode = TilingLeaf | TilingSplit;
export type TilingDockEdge = 'left' | 'right' | 'top' | 'bottom' | 'center';
/** A CSS length `f * 100% + px`: nested splits combine container fractions and fixed gutters. */
type Length = { f: number; px: number };
type Rect = { left: Length; top: Length; width: Length; height: Length };
type SeparatorLayout = {
  path: number[]; index: number; direction: TilingDirection; rect: Rect; available: Length;
  value: number; min: number; max: number;
};
export type TilingGeometry = { panes: Map<string, Rect>; separators: SeparatorLayout[]; alignEnd: string | null };
type Position = { top: number; left: number };
/** The host React pointer/keyboard events this layout reads. */
type PointerInput = {
  button: number; pointerId: number; clientX: number; clientY: number; currentTarget: HTMLElement; preventDefault(): void;
};
type PanePositionSnapshots = Map<string, () => void>;
type LayoutProps = {
  reviewActionId: string;
  tracks: TilingTrack[];
  rows: TilingOrderedRow[];
  visibility: string | null;
  setVisibility(trackId: string | null): boolean;
  renderTable(rows: TilingOrderedRow[], setSurface: (element: HTMLElement | null) => void): unknown;
  activeRegionByTrack: Record<string, string | null>;
  playingState: Record<string, boolean>;
  recordings: BabelComparisonRecording[];
  /** Babel's own colour of each speaker's track, by track ID. */
  speakerColors: Record<string, string>;
  /** Host element shown above the panes, or null. */
  notice: unknown;
};

export const TILING_LAYOUT_STORAGE_PREFIX = 'babel-helper:tiling-layout:';
const GUTTER = 8;
const DOCK_EDGE_FRACTION = 0.25;
const DRAG_THRESHOLD = 4;
const EMPTY_POSITION: Position = { top: 0, left: 0 };
const isSplit = (node: TilingNode): node is TilingSplit => 'children' in node;

/** Two panes keep the former 20–80% range; more siblings may shrink further. */
export const minTilingFraction = (siblings: number) => Math.min(0.2, 0.5 / siblings);

const equalSizes = (count: number) => Array.from({ length: count }, () => 1 / count);
function group(direction: TilingDirection, children: TilingNode[]): TilingNode {
  return children.length === 1 ? children[0] : { direction, children, sizes: equalSizes(children.length) };
}

/** One row up to three speakers, 2×2 for four, otherwise rows of ⌈√N⌉ columns. */
export function defaultTilingTree(trackIds: string[]): TilingNode {
  if (!trackIds.length) throw new Error('Tiling needs at least one speaker track');
  if (trackIds.length <= 3) return group('row', trackIds.map(trackId => ({ trackId })));
  const columns = trackIds.length === 4 ? 2 : Math.ceil(Math.sqrt(trackIds.length));
  const rows: TilingNode[] = [];
  for (let start = 0; start < trackIds.length; start += columns) {
    rows.push(group('row', trackIds.slice(start, start + columns).map(trackId => ({ trackId }))));
  }
  return group('column', rows);
}

export function tilingLeaves(node: TilingNode, out: string[] = []): string[] {
  if (isSplit(node)) for (const child of node.children) tilingLeaves(child, out);
  else out.push(node.trackId);
  return out;
}

/** Collapses single-child splits, merges same-direction nesting and rescales sizes to 1. */
export function normalizeTilingTree(node: TilingNode): TilingNode {
  if (!isSplit(node)) return node;
  const children: TilingNode[] = [], sizes: number[] = [];
  node.children.forEach((child, index) => {
    const normalized = normalizeTilingTree(child);
    if (isSplit(normalized) && normalized.direction === node.direction) {
      normalized.children.forEach((nested, nestedIndex) => {
        children.push(nested);
        sizes.push(normalized.sizes[nestedIndex] * node.sizes[index]);
      });
    } else {
      children.push(normalized);
      sizes.push(node.sizes[index]);
    }
  });
  if (children.length === 1) return children[0];
  const total = sizes.reduce((sum, size) => sum + size, 0);
  return { direction: node.direction, children, sizes: sizes.map(size => size / total) };
}

function removeLeaf(node: TilingNode, trackId: string): TilingNode | null {
  if (!isSplit(node)) return node.trackId === trackId ? null : node;
  const children: TilingNode[] = [], sizes: number[] = [];
  node.children.forEach((child, index) => {
    const next = removeLeaf(child, trackId);
    if (next) { children.push(next); sizes.push(node.sizes[index]); }
  });
  return children.length ? { direction: node.direction, children, sizes } : null;
}

function insertBeside(node: TilingNode, targetId: string, source: TilingLeaf,
  direction: TilingDirection, before: boolean): TilingNode {
  if (!isSplit(node)) {
    return node.trackId === targetId
      ? { direction, children: before ? [source, node] : [node, source], sizes: [0.5, 0.5] }
      : node;
  }
  const index = node.children.findIndex(child => !isSplit(child) && child.trackId === targetId);
  if (index >= 0 && node.direction === direction) {
    const half = node.sizes[index] / 2, at = before ? index : index + 1;
    const children = [...node.children], sizes = [...node.sizes];
    sizes[index] = half;
    children.splice(at, 0, source);
    sizes.splice(at, 0, half);
    return { direction, children, sizes };
  }
  return { ...node, children: node.children.map(child => insertBeside(child, targetId, source, direction, before)) };
}

export function swapTilingPanes(node: TilingNode, first: string, second: string): TilingNode {
  if (isSplit(node)) return { ...node, children: node.children.map(child => swapTilingPanes(child, first, second)) };
  return node.trackId === first ? { trackId: second } : node.trackId === second ? { trackId: first } : node;
}

/** Edge drops dock the source beside the target; a center drop swaps the two speakers. */
export function dockTilingPane(tree: TilingNode, sourceId: string, targetId: string, edge: TilingDockEdge): TilingNode {
  if (sourceId === targetId) return tree;
  if (edge === 'center') return swapTilingPanes(tree, sourceId, targetId);
  const remaining = removeLeaf(tree, sourceId);
  if (!remaining) return tree;
  const direction = edge === 'left' || edge === 'right' ? 'row' : 'column';
  return normalizeTilingTree(insertBeside(normalizeTilingTree(remaining), targetId, { trackId: sourceId },
    direction, edge === 'left' || edge === 'top'));
}

/** Every speaker moves one pane forward in tree order; the last wraps to the first. Shape and sizes stay. */
export function rotateTilingTree(tree: TilingNode): TilingNode {
  const ids = tilingLeaves(tree);
  let slot = 0;
  const assign = (node: TilingNode): TilingNode => isSplit(node)
    ? { ...node, children: node.children.map(assign) }
    : { trackId: ids[(slot++ + ids.length - 1) % ids.length] };
  return assign(tree);
}

function updateSplit(node: TilingNode, path: number[], update: (split: TilingSplit) => TilingSplit): TilingNode {
  if (!isSplit(node)) throw new Error('Tiling separator no longer matches the layout');
  if (!path.length) return update(node);
  const [head, ...rest] = path;
  const children = [...node.children];
  children[head] = updateSplit(children[head], rest, update);
  return { ...node, children };
}

function separatorBounds(sizes: number[], index: number) {
  const pair = sizes[index] + sizes[index + 1];
  const min = Math.min(minTilingFraction(sizes.length), pair / 2);
  return { pair, min, max: pair - min };
}

/** Sets the pane before separator `index` to `value`, clamped; its neighbour absorbs the change. */
export function resizeTilingSplit(tree: TilingNode, path: number[], index: number, value: number): TilingNode {
  return updateSplit(tree, path, split => {
    const { pair, min, max } = separatorBounds(split.sizes, index);
    const next = Math.max(min, Math.min(max, value));
    const sizes = [...split.sizes];
    sizes[index] = next;
    sizes[index + 1] = pair - next;
    return { ...split, sizes };
  });
}

export function equalizeTilingSplit(tree: TilingNode, path: number[]): TilingNode {
  return updateSplit(tree, path, split => ({ ...split, sizes: equalSizes(split.children.length) }));
}

const add = (a: Length, b: Length): Length => ({ f: a.f + b.f, px: a.px + b.px });
const scale = (a: Length, factor: number): Length => ({ f: a.f * factor, px: a.px * factor });
const css = (length: Length) => `calc(${+(length.f * 100).toFixed(4)}% + ${+length.px.toFixed(2)}px)`;
const rectStyle = (rect: Rect) => ({
  position: 'absolute', left: css(rect.left), top: css(rect.top), width: css(rect.width), height: css(rect.height)
});

/** Pane rectangles and separators for the current tree, relative to the panes container. */
export function layoutTilingTree(tree: TilingNode): TilingGeometry {
  const panes = new Map<string, Rect>(), separators: SeparatorLayout[] = [];
  const visit = (node: TilingNode, rect: Rect, path: number[]) => {
    if (!isSplit(node)) { panes.set(node.trackId, rect); return; }
    const row = node.direction === 'row';
    const extent = row ? rect.width : rect.height;
    const available = add(extent, { f: 0, px: -GUTTER * (node.children.length - 1) });
    let offset = row ? rect.left : rect.top;
    node.children.forEach((child, index) => {
      const size = scale(available, node.sizes[index]);
      visit(child, row ? { ...rect, left: offset, width: size } : { ...rect, top: offset, height: size }, [...path, index]);
      offset = add(offset, size);
      if (index === node.children.length - 1) return;
      const gutter = { f: 0, px: GUTTER };
      const { min, max } = separatorBounds(node.sizes, index);
      separators.push({ path, index, direction: node.direction, available, value: node.sizes[index], min, max,
        rect: row ? { ...rect, left: offset, width: gutter } : { ...rect, top: offset, height: gutter } });
      offset = add(offset, gutter);
    });
  };
  const whole = { f: 1, px: 0 }, start = { f: 0, px: 0 };
  visit(tree, { left: start, top: start, width: whole, height: whole }, []);
  // Right-aligned text toward the divider only for exactly two panes side by side.
  const alignEnd = isSplit(tree) && tree.direction === 'row' && tree.children.length === 2 && !isSplit(tree.children[0])
    ? tree.children[0].trackId : null;
  return { panes, separators, alignEnd };
}

type StoredNode = { slot: number } | { direction: TilingDirection; children: StoredNode[]; sizes: number[] };

/** Stored layouts name speakers by their index in Babel's track order, so a layout applies to
 * every task with the same speaker count. Anything malformed yields null (the default layout). */
export function parseTilingLayout(value: unknown, trackIds: string[]): TilingNode | null {
  const seen = new Set<number>();
  const parse = (node: unknown, depth: number): TilingNode | null => {
    if (!node || typeof node !== 'object' || depth > trackIds.length) return null;
    if ('slot' in node) {
      const slot = node.slot;
      if (!Number.isInteger(slot) || typeof slot !== 'number' || slot < 0 || slot >= trackIds.length || seen.has(slot)) return null;
      seen.add(slot);
      return { trackId: trackIds[slot] };
    }
    if (!('direction' in node) || !('children' in node) || !('sizes' in node)) return null;
    const { direction, children, sizes } = node;
    if ((direction !== 'row' && direction !== 'column') || !Array.isArray(children) || !Array.isArray(sizes) ||
        children.length < 2 || sizes.length !== children.length ||
        !sizes.every(size => typeof size === 'number' && Number.isFinite(size) && size > 0) ||
        Math.abs(sizes.reduce((sum, size) => sum + size, 0) - 1) > 1e-3) return null;
    const parsed: TilingNode[] = [];
    for (const child of children) {
      const next = parse(child, depth + 1);
      if (!next) return null;
      parsed.push(next);
    }
    return { direction, children: parsed, sizes: [...sizes] };
  };
  const tree = parse(value, 0);
  return tree && seen.size === trackIds.length ? normalizeTilingTree(tree) : null;
}

export function serializeTilingLayout(tree: TilingNode, trackIds: string[]): StoredNode {
  if (isSplit(tree)) {
    return { direction: tree.direction, children: tree.children.map(child => serializeTilingLayout(child, trackIds)), sizes: tree.sizes };
  }
  const slot = trackIds.indexOf(tree.trackId);
  if (slot < 0) throw new Error('Tiling pane has no current speaker track');
  return { slot };
}

function readTilingTree(trackIds: string[]): TilingNode {
  let stored: unknown = null;
  try {
    const value = localStorage.getItem(`${TILING_LAYOUT_STORAGE_PREFIX}${trackIds.length}`);
    stored = value === null ? null : JSON.parse(value);
  } catch { stored = null; }
  return parseTilingLayout(stored, trackIds) ?? defaultTilingTree(trackIds);
}
function saveTilingTree(tree: TilingNode, trackIds: string[]) {
  // Layout preferences are optional; unavailable site storage must not block editing.
  try {
    localStorage.setItem(`${TILING_LAYOUT_STORAGE_PREFIX}${trackIds.length}`, JSON.stringify(serializeTilingLayout(tree, trackIds)));
  } catch { /* session-only layout */ }
}

/** A comparison ghost row carries Babel's speaker key, not a recording ID: see `babelComparisonTracks`. */
export function partitionTilingRows(tracks: TilingTrack[], rows: TilingOrderedRow[], recordings: BabelComparisonRecording[]) {
  const byTrack = new Map(tracks.map(track => [track.id, [] as TilingOrderedRow[]]));
  const comparisonTracks = babelComparisonTracks(recordings);
  for (const row of rows) {
    const id = row.turn ? row.turn.processedRecordingId : row.ghost && comparisonTracks.get(row.ghost.processedRecordingId);
    const bucket = id && byTrack.get(id);
    if (!bucket) throw new Error('Tiling segment has no current speaker track');
    bucket.push(row);
  }
  return byTrack;
}

type HeaderDrag = {
  pointerId: number; trackId: string; x: number; y: number; active: boolean;
  target: { trackId: string; edge: TilingDockEdge } | null;
};
type DropZone = { trackId: string; edge: TilingDockEdge; left: number; top: number; width: number; height: number };
type HeaderHandlers = {
  down(event: PointerInput, trackId: string): void; move(event: PointerInput): void;
  up(event: PointerInput): void; cancel(event: PointerInput): void;
};

/** Host React is injected, just as for the shared captured Classic views. */
export function createTilingLayout(React: any, jsx: any, flushSync: (callback: () => void) => void) {
  function Pane({ track, color, rows, visible, solo, rect, slot, alignEnd, dragging, header, snapshots, renderTable, activeId, playing }: {
    track: TilingTrack; color: string | undefined; rows: TilingOrderedRow[]; visible: boolean; solo: boolean; rect: Rect; slot: number;
    alignEnd: boolean; dragging: boolean; header: HeaderHandlers;
    snapshots: PanePositionSnapshots; renderTable: LayoutProps['renderTable']; activeId: string | null; playing: boolean;
  }) {
    const viewport = React.useRef(null) as { current: HTMLDivElement | null };
    const policyRef = React.useRef(null) as { current: ClassicScrollPolicy | null };
    if (!policyRef.current) policyRef.current = createClassicScrollPolicy({ independent: true });
    const policy = policyRef.current;
    const [positions] = React.useState(() => new Map<string, Position>()) as [Map<string, Position>];
    const last = React.useRef(EMPTY_POSITION) as { current: Position };
    const layout = solo ? 'solo' : 'tiled';
    const rememberPosition = React.useCallback(() => {
      if (!visible || !viewport.current) return;
      const value = { top: viewport.current.scrollTop, left: viewport.current.scrollLeft };
      positions.set(layout, value);
      last.current = value;
    }, [visible, layout, positions]);
    React.useLayoutEffect(() => {
      snapshots.set(track.id, rememberPosition);
      return () => { snapshots.delete(track.id); };
    }, [snapshots, track.id, rememberPosition]);
    React.useLayoutEffect(() => {
      policy.setContainer(viewport.current);
      return () => policy.release();
    }, [policy]);
    React.useLayoutEffect(() => {
      if (!visible || !viewport.current) return;
      const saved = positions.get(layout) ?? last.current;
      policy.restore(saved.top);
      viewport.current.scrollLeft = saved.left;
    }, [visible, layout, slot, policy]);
    React.useLayoutEffect(() => {
      policy.setPlaying(playing);
      if (visible) policy.follow(activeId);
    }, [activeId, playing, visible, policy]);
    return jsx.jsxs('section', {
      'data-babel-tiling-pane': track.id, hidden: !visible, 'aria-label': `${track.label} transcript`,
      'data-babel-tiling-align': alignEnd ? 'end' : undefined,
      'data-babel-tiling-dragging': dragging ? '' : undefined,
      // The speaker is told by colour: rows carry a faint tint of it and the grip a stronger one.
      style: { ...rectStyle(rect), ...(color ? { '--babel-tiling-speaker': color } : {}) }, className: 'babel-tiling-pane', children: [
        // No title bar: a slim strip is all that is left of it, to drag the speaker to another pane.
        jsx.jsx('div', {
          className: 'babel-tiling-grip', hidden: solo, title: `${track.label}: drag to another pane to move this speaker`,
          onPointerDown: (event: PointerInput) => header.down(event, track.id),
          onPointerMove: header.move, onPointerUp: header.up,
          onPointerCancel: header.cancel, onLostPointerCapture: header.cancel
        }),
        jsx.jsx('div', {
          ref: viewport, 'data-transcript-scroll': true, className: 'babel-tiling-scroll',
          onScroll: rememberPosition,
          children: renderTable(rows, policy.setSurface)
        })
      ]
    });
  }

  return function TilingLayout(props: LayoutProps) {
    const { tracks, rows, visibility, setVisibility } = props;
    const root = React.useRef(null) as { current: HTMLDivElement | null };
    const panes = React.useRef(null) as { current: HTMLDivElement | null };
    const trackIds = React.useMemo(() => tracks.map(track => track.id), [tracks]) as string[];
    const tracksKey = trackIds.join('\n');
    const stored = React.useMemo(() => readTilingTree(trackIds), [tracksKey]) as TilingNode;
    const [state, setState] = React.useState(() => ({ key: tracksKey, tree: stored })) as
      [{ key: string; tree: TilingNode }, (next: { key: string; tree: TilingNode }) => void];
    const tree = state.key === tracksKey ? state.tree : stored;
    const treeRef = React.useRef(tree) as { current: TilingNode };
    treeRef.current = tree;
    const [snapshots] = React.useState(() => new Map<string, () => void>()) as [PanePositionSnapshots];
    const [dropZone, setDropZone] = React.useState(null) as [DropZone | null, (zone: DropZone | null) => void];
    const [draggedId, setDraggedId] = React.useState(null) as [string | null, (id: string | null) => void];
    const resize = React.useRef(null) as {
      current: { pointerId: number; path: number[]; index: number; origin: number; initial: number; extent: number } | null;
    };
    const header = React.useRef(null) as { current: HeaderDrag | null };
    const commit = (next: TilingNode, persist: boolean) => {
      treeRef.current = next;
      setState({ key: tracksKey, tree: next });
      if (persist) saveTilingTree(next, trackIds);
    };
    const partition = React.useMemo(() => partitionTilingRows(tracks, rows, props.recordings),
      [tracks, rows, props.recordings]) as Map<string, TilingOrderedRow[]>;
    const solo = visibility !== null && tracks.some(track => track.id === visibility);
    const layout = React.useMemo(() => layoutTilingTree(tree), [tree]) as TilingGeometry;
    const slots = React.useMemo(() => new Map(tilingLeaves(tree).map((id, slot) => [id, slot])), [tree]) as Map<string, number>;
    React.useLayoutEffect(() => {
      const element = root.current;
      if (!element) return;
      const request = (event: Event) => {
        const detail = (event as CustomEvent).detail;
        let command: { action?: string; trackId?: string | null; annotationId?: string };
        try { command = JSON.parse(detail); } catch { return; }
        if (!command) return;
        if (command.action === 'rotate') {
          if (tracks.length < 2 || resize.current || header.current?.active || !flushBabelClassicInputs()) return;
          for (const capture of snapshots.values()) capture();
          flushSync(() => commit(rotateTilingTree(treeRef.current), true));
          event.preventDefault();
          return;
        }
        if (!(command.trackId === null || typeof command.trackId === 'string')) return;
        if (!setVisibility(command.trackId)) return;
        if (typeof command.annotationId !== 'string') return;
        const row = element.querySelector<HTMLElement>(`[data-annotation-id="${CSS.escape(command.annotationId)}"]`);
        const viewport = row?.closest<HTMLElement>('[data-transcript-scroll]');
        if (!row || !viewport || row.closest('[hidden]')) return;
        const top = getClassicTranscriptScrollTop(viewport, row);
        if (top !== null) scrollTranscriptTo(viewport, top);
      };
      element.addEventListener(TILING_LAYOUT_EVENT, request);
      return () => element.removeEventListener(TILING_LAYOUT_EVENT, request);
    }, [setVisibility, tracks, snapshots, tracksKey]);

    const endHeaderDrag = () => {
      header.current = null;
      setDropZone(null);
      setDraggedId(null);
    };
    // Escape only cancels the drag; it still reaches Helper's own Escape handling.
    React.useEffect(() => {
      if (!draggedId) return;
      const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') endHeaderDrag(); };
      window.addEventListener('keydown', cancel, true);
      return () => window.removeEventListener('keydown', cancel, true);
    }, [draggedId]);
    const findDrop = (x: number, y: number, sourceId: string): DropZone | null => {
      const container = panes.current;
      if (!container) return null;
      const origin = container.getBoundingClientRect();
      for (const pane of Array.from(container.querySelectorAll<HTMLElement>('[data-babel-tiling-pane]'))) {
        const trackId = pane.getAttribute('data-babel-tiling-pane');
        if (!trackId || trackId === sourceId || pane.hidden) continue;
        const bounds = pane.getBoundingClientRect();
        if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom || !bounds.width || !bounds.height) continue;
        const distances: [TilingDockEdge, number][] = [
          ['left', (x - bounds.left) / bounds.width], ['right', (bounds.right - x) / bounds.width],
          ['top', (y - bounds.top) / bounds.height], ['bottom', (bounds.bottom - y) / bounds.height]];
        const [nearest, distance] = distances.reduce((best, entry) => entry[1] < best[1] ? entry : best);
        const edge = distance < DOCK_EDGE_FRACTION ? nearest : 'center';
        const left = bounds.left - origin.left, top = bounds.top - origin.top;
        const halfWidth = bounds.width / 2, halfHeight = bounds.height / 2;
        return { trackId, edge,
          left: edge === 'right' ? left + halfWidth : left, top: edge === 'bottom' ? top + halfHeight : top,
          width: edge === 'left' || edge === 'right' ? halfWidth : bounds.width,
          height: edge === 'top' || edge === 'bottom' ? halfHeight : bounds.height };
      }
      return null;
    };
    const headerHandlers: HeaderHandlers = {
      down(event, trackId) {
        if (event.button !== 0 || solo || tracks.length < 2 || header.current || resize.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        header.current = { pointerId: event.pointerId, trackId, x: event.clientX, y: event.clientY, active: false, target: null };
      },
      move(event) {
        const drag = header.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        if (!drag.active) {
          if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_THRESHOLD) return;
          drag.active = true;
          setDraggedId(drag.trackId);
        }
        const zone = findDrop(event.clientX, event.clientY, drag.trackId);
        drag.target = zone && { trackId: zone.trackId, edge: zone.edge };
        setDropZone(zone);
      },
      up(event) {
        const drag = header.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        endHeaderDrag();
        if (!drag.active || !drag.target || !flushBabelClassicInputs()) return;
        for (const capture of snapshots.values()) capture();
        commit(dockTilingPane(treeRef.current, drag.trackId, drag.target.trackId, drag.target.edge), true);
      },
      cancel(event) {
        if (header.current?.pointerId === event.pointerId) endHeaderDrag();
      }
    };

    const finishResize = (event: PointerInput, cancel = false) => {
      const current = resize.current;
      if (!current || current.pointerId !== event.pointerId) return;
      if (!cancel) saveTilingTree(treeRef.current, trackIds);
      resize.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    };
    const separators = solo ? [] : layout.separators.map(separator => {
      const row = separator.direction === 'row';
      return jsx.jsx('div', {
        role: 'separator', tabIndex: 0,
        'aria-label': 'Resize speaker panes', 'aria-orientation': row ? 'vertical' : 'horizontal',
        'aria-valuemin': Math.round(separator.min * 100), 'aria-valuemax': Math.round(separator.max * 100),
        'aria-valuenow': Math.round(separator.value * 100),
        'data-babel-tiling-direction': separator.direction,
        className: 'babel-tiling-divider', style: rectStyle(separator.rect),
        onPointerDown: (event: PointerInput) => {
          if (event.button !== 0 || !panes.current || header.current) return;
          event.preventDefault();
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          const bounds = panes.current.getBoundingClientRect();
          resize.current = { pointerId: event.pointerId, path: separator.path, index: separator.index,
            origin: row ? event.clientX : event.clientY, initial: separator.value,
            extent: separator.available.f * (row ? bounds.width : bounds.height) + separator.available.px };
        },
        onPointerMove: (event: PointerInput) => {
          const current = resize.current;
          if (!current || current.pointerId !== event.pointerId || current.extent <= 0) return;
          const delta = (row ? event.clientX : event.clientY) - current.origin;
          commit(resizeTilingSplit(treeRef.current, current.path, current.index, current.initial + delta / current.extent), false);
        },
        onPointerUp: (event: PointerInput) => finishResize(event),
        onPointerCancel: (event: PointerInput) => finishResize(event, true),
        onLostPointerCapture: () => { resize.current = null; },
        onDoubleClick: () => commit(equalizeTilingSplit(treeRef.current, separator.path), true),
        onKeyDown: (event: KeyboardEvent) => {
          const step = event.shiftKey ? 0.1 : 0.02;
          const decrease = row ? 'ArrowLeft' : 'ArrowUp';
          const increase = row ? 'ArrowRight' : 'ArrowDown';
          const value = event.key === decrease ? separator.value - step : event.key === increase ? separator.value + step :
            event.key === 'Home' ? separator.min : event.key === 'End' ? separator.max : null;
          if (value === null && event.key !== 'Enter') return;
          event.preventDefault(); event.stopPropagation();
          commit(value === null ? equalizeTilingSplit(treeRef.current, separator.path)
            : resizeTilingSplit(treeRef.current, separator.path, separator.index, value), true);
        }
      }, `${separator.path.join('.')}:${separator.index}`);
    });
    const full: Rect = { left: { f: 0, px: 0 }, top: { f: 0, px: 0 }, width: { f: 1, px: 0 }, height: { f: 1, px: 0 } };
    return jsx.jsxs('div', {
      ref: root, 'data-babel-tiling': '', 'data-babel-tiling-visibility': solo ? visibility : 'all',
      className: 'babel-tiling', children: [props.notice,
        jsx.jsxs('div', { ref: panes, className: 'babel-tiling-panes', children: [
          ...tracks.map(track => jsx.jsx(Pane, {
            track, color: props.speakerColors[track.id], rows: partition.get(track.id) ?? [], visible: !solo || visibility === track.id, solo,
            rect: solo ? full : layout.panes.get(track.id) ?? full, slot: slots.get(track.id) ?? 0,
            alignEnd: !solo && layout.alignEnd === track.id, dragging: draggedId === track.id,
            header: headerHandlers, snapshots,
            renderTable: props.renderTable, activeId: props.activeRegionByTrack[track.id] ?? null,
            playing: Boolean(props.playingState[track.id])
          }, `${props.reviewActionId}:${track.id}`)),
          ...separators,
          ...(dropZone ? [jsx.jsx('div', {
            className: 'babel-tiling-drop', 'data-babel-tiling-drop-edge': dropZone.edge, 'aria-hidden': 'true',
            style: { position: 'absolute', left: dropZone.left, top: dropZone.top, width: dropZone.width, height: dropZone.height }
          }, 'drop')] : [])
        ] })]
    });
  };
}
