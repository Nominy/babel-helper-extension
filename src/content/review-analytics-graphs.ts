import type { FeedbackBucket } from '../core/review-analytics';

const SVG = 'http://www.w3.org/2000/svg';
const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const DATE = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

export interface GraphScale { min: number; max: number; label: string; unit: string }

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, number | string> = {}, text = '') {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (text) node.textContent = text;
  return node;
}

export function feedbackGraph(buckets: FeedbackBucket[], scale: GraphScale, turnaround: boolean, width: number) {
  const left = turnaround ? 58 : 34, right = Math.max(width - 12, left + 48), top = 12, bottom = 130;
  const graph = svg('svg', { viewBox: `0 0 ${right + 12} 160`, role: 'img', 'aria-label': `${scale.label} by feedback date` });
  const x = (i: number) => left + (i + 0.5) * (right - left) / buckets.length;
  const y = (value: number) => bottom - (value - scale.min) * (bottom - top) / (scale.max - scale.min);
  for (let i = 0; i < 3; i++) {
    const value = scale.min + (scale.max - scale.min) * i / 2, pos = y(value);
    graph.append(svg('line', { x1: left, x2: right, y1: pos, y2: pos, class: 'bh-ra-axis' }),
      svg('text', { x: left - 6, y: pos + 4, 'text-anchor': 'end' }, `${NUMBER.format(value)}${scale.unit}`));
  }
  for (const i of new Set([0, Math.floor(buckets.length / 2), buckets.length - 1])) {
    graph.append(svg('text', { x: x(i), y: bottom + 20, 'text-anchor': 'middle' }, DATE.format(buckets[i].start)));
  }
  const description: string[] = [];
  for (const key of turnaround ? ['average', 'median'] as const : ['average'] as const) {
    const median = key === 'median';
    const series = svg('g', { class: median ? 'bh-ra-median' : 'bh-ra-average' });
    let path = '', contiguous = false;
    for (const [i, bucket] of buckets.entries()) {
      const value = bucket[key];
      if (value === null) { contiguous = false; continue; }
      const cx = x(i), cy = y(value);
      path += `${contiguous ? 'L' : 'M'}${cx.toFixed(1)},${cy.toFixed(1)}`;
      contiguous = true;
      const point = svg('circle', { cx, cy, r: 3.5 });
      const start = DATE.format(bucket.start), end = DATE.format(bucket.end - 1);
      const label = `${start === end ? start : `${start} – ${end}`} · ${median ? 'Median' : 'Average'} ${NUMBER.format(value)}${scale.unit} · n=${bucket.count}`;
      point.append(svg('title', {}, label));
      series.append(point);
      description.push(label);
    }
    series.prepend(svg('path', { d: path, fill: 'none' }));
    graph.append(series);
  }
  graph.prepend(svg('desc', {}, description.join('. ')));
  return graph;
}

export function reviewerDot(value: number | null, scale: GraphScale) {
  const track = document.createElement('span');
  track.className = 'bh-ra-dot-track';
  track.setAttribute('aria-hidden', 'true');
  if (value !== null) {
    const dot = document.createElement('span');
    dot.style.left = `${100 * (value - scale.min) / (scale.max - scale.min)}%`;
    track.append(dot);
  }
  return track;
}
