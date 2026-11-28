/*!
 * Animal dictionary from unique-names-generator (MIT).
 * Copyright (c) 2018-2022 AndreaSonny <andreasonny83@gmail.com> (https://github.com/andreasonny83)
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
import { animals } from 'unique-names-generator';

type Json = Record<string, unknown>;
type Call = [procedure: string, input: Json];
type Result = { data: unknown; error?: never } | { data?: never; error: string };

export const REVIEW_PAGE_SIZE = 24;
const BATCH_SIZE = 8;
const PARALLEL_BATCHES = 4;
const ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const HOUR = 3_600_000;
const FEEDBACK = 'transcriptionFeedbackForm.';
const TRANSCRIPTIONS = 'transcriptions.';

const record = (value: unknown): Json => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
const id = (value: unknown) => typeof value === 'string' && ID.test(value) ? value : '';
const timestamp = (value: unknown) => Date.parse(text(value));

export interface ScoreField { id: string; label: string; values: Map<string, number>; scaleLabels: Map<number, string> }
export interface FeedbackRow {
  actionId: string;
  formId: string;
  submitted: number;
  received: number;
  ratings: Map<string, number>;
  notes: { label: string; value: string }[];
}
interface NativeReview { worker: string; created: number }
export interface Attribution {
  author: string;
  history: { reviewer: string; created: number }[];
  issue: string;
}

export interface ProjectFeedback {
  rows: FeedbackRow[];
  scores: ScoreField[];
  scoringIssue: string;
  projectName: string;
  linkIssue: string;
}

async function batch(calls: Call[], signal: AbortSignal): Promise<Result[]> {
  const payload = JSON.stringify(Object.fromEntries(calls.map(([, input], i) => [i, { json: input }])));
  const procedures = calls.map(([name]) => name).join(',');
  signal.throwIfAborted();
  const request = new AbortController();
  const abort = () => request.abort(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(() => request.abort(new DOMException('Babel request timed out', 'TimeoutError')), 6500);
  try {
    const response = await fetch(`/api/trpc/${procedures}?batch=1&input=${encodeURIComponent(payload)}`, { signal: request.signal });
    const frames: unknown = await response.json().catch(() => null);
    if (!Array.isArray(frames) || frames.length !== calls.length) {
      throw new Error(response.ok ? 'Unexpected Babel response' : `Babel HTTP ${response.status}`);
    }
    return frames.map((frame, i) => {
      const result = record(record(record(frame).result).data);
      if (Object.prototype.hasOwnProperty.call(result, 'json')) return { data: result.json };
      const detail = record(record(record(frame).error).json);
      const status = record(detail.data).httpStatus ?? response.status;
      return { error: `${calls[i][0]}: Babel ${text(detail.code) || `HTTP ${status}`}` };
    });
  } catch (error) {
    if (request.signal.aborted && !signal.aborted) error = request.signal.reason;
    signal.throwIfAborted();
    const message = error instanceof Error && error.name === 'TimeoutError' ? 'Babel request timed out'
      : error instanceof Error ? error.message : 'Babel request failed';
    return calls.map(([name]) => ({ error: `${name}: ${message}` }));
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

async function batches(calls: Call[], signal: AbortSignal): Promise<Result[]> {
  const results: Result[] = [];
  const wave = BATCH_SIZE * PARALLEL_BATCHES;
  for (let i = 0; i < calls.length; i += wave) {
    const pending: Promise<Result[]>[] = [];
    for (let j = i; j < Math.min(calls.length, i + wave); j += BATCH_SIZE) {
      pending.push(batch(calls.slice(j, j + BATCH_SIZE), signal));
    }
    results.push(...(await Promise.all(pending)).flat());
  }
  return results;
}

export function feedbackRows(data: unknown, fields: Map<string, Json>, scores: ScoreField[]): FeedbackRow[] {
  if (!Array.isArray(data)) throw new Error('Babel did not return a feedback list.');
  const byForm = new Map<string, FeedbackRow>();
  const scoreFields = new Map(scores.map(field => [field.id, field]));
  for (const raw of data) {
    const row = record(raw);
    const actionId = id(row.peerReviewActionId), formId = id(row.formStepResponseId);
    const submitted = timestamp(row.submissionDate), received = timestamp(row.feedbackDate);
    if (!actionId || !formId || !Number.isFinite(received) || !Number.isFinite(submitted) || !Array.isArray(row.inputResponses)) {
      throw new Error('Babel returned a feedback record without its submission, form or dates.');
    }
    const ratings = new Map<string, number>(), notes: FeedbackRow['notes'] = [];
    for (const response of row.inputResponses) {
      const entry = record(response), fieldId = text(entry.formInputId);
      const value = typeof entry.value === 'number' ? String(entry.value) : text(entry.value);
      const scoreField = scoreFields.get(fieldId);
      const score = scoreField?.values.get(value);
      if (score !== undefined) ratings.set(fieldId, score);
      else if (value && !scoreField) notes.push({ label: text(fields.get(fieldId)?.label) || 'Feedback field', value });
    }
    byForm.set(formId, { actionId, formId, submitted, received, ratings, notes });
  }
  return [...byForm.values()].sort((a, b) => b.received - a.received);
}

export async function loadFeedback(projectId: string, signal: AbortSignal): Promise<ProjectFeedback> {
  const [feed, form, project] = await batch([[`${FEEDBACK}getFeedbackReceivedList`, { projectId }],
    [`${FEEDBACK}getForm`, { projectId }], ['worker.getProjectById', { projectId }]], signal);
  if (feed.error) throw new Error(feed.error);
  const fields = new Map<string, Json>(), scores: ScoreField[] = [];
  const firstStep = id(record(list(record(form.data).steps)[0]).id);
  let scoringIssue = form.error || (!firstStep ? 'No feedback form is available for this project.' : '');
  if (firstStep) {
    const [inputs] = await batch([['forms.getFormInputsByStepId', { stepId: firstStep }]], signal);
    if (inputs.error || !Array.isArray(inputs.data)) scoringIssue = inputs.error || 'Babel did not return feedback form fields.';
    for (const raw of list(inputs.data)) {
      const field = record(raw), fieldId = id(field.id), label = text(field.label);
      if (!fieldId || !label) continue;
      fields.set(fieldId, field);
      if (field.type !== 'likert') continue;
      const values = new Map<string, number>(), scaleLabels = new Map<number, string>();
      const labels = list(field.valueLabels);
      for (const [i, value] of list(field.values).entries()) {
        if (typeof value !== 'number' || !Number.isFinite(value)) continue;
        values.set(String(value), value);
        const label = text(labels[i]);
        if (label) scaleLabels.set(value, label);
      }
      if (values.size) scores.push({ id: fieldId, label, values, scaleLabels });
    }
  }
  const projectName = text(record(project.data).name);
  return { rows: feedbackRows(feed.data, fields, scores), scores, scoringIssue, projectName, linkIssue: project.error ?? '' };
}

function parseHistory(data: unknown): NativeReview[] {
  const history = new Map<string, NativeReview>();
  for (const raw of list(data)) {
    const action = record(raw), actionId = id(action.id);
    if (action.level === 2 && actionId) {
      history.set(actionId, { worker: id(action.workerId).toLowerCase(), created: timestamp(action.createdAt) });
    }
  }
  return [...history.values()].sort((a, b) => a.created - b.created);
}

function authorFor(row: FeedbackRow, detail: unknown, history: NativeReview[]) {
  const feedback = record(detail);
  if (feedback.reviewActionId !== row.actionId || feedback.formStepResponseId !== row.formId || feedback.status !== 'completed') {
    return { author: '', issue: 'Babel did not return a completed detail for this feedback form.' };
  }
  const worker = id(feedback.workerId).toLowerCase();
  if (!worker || !history.some(action => action.worker === worker)) {
    return { author: '', issue: 'Feedback author could not be matched to an L2 review.' };
  }
  return { author: worker, issue: '' };
}

// Curated for playful labels rather than applying the upstream dictionary's
// judgmental adjectives to real reviewers. Keep the order stable.
const ADJECTIVES = [
  'Amber', 'Arctic', 'Bashful', 'Breezy', 'Bright', 'Bubbly', 'Cheery', 'Cinder',
  'Cloudy', 'Cobalt', 'Copper', 'Cosmic', 'Cozy', 'Crimson', 'Curious', 'Dapper',
  'Dappled', 'Dreamy', 'Drowsy', 'Dusty', 'Emerald', 'Fiery', 'Fluffy', 'Foggy',
  'Frosty', 'Gentle', 'Giddy', 'Gleaming', 'Golden', 'Goofy', 'Hidden', 'Icy',
  'Indigo', 'Jade', 'Jolly', 'Lilac', 'Lively', 'Lucky', 'Merry', 'Misty',
  'Mossy', 'Nimbus', 'Nimble', 'Peachy', 'Pebbly', 'Perky', 'Plucky', 'Rosy',
  'Ruby', 'Rusty', 'Sandy', 'Shimmering', 'Shy', 'Silver', 'Sleepy', 'Snowy',
  'Sparkly', 'Speckled', 'Spirited', 'Starry', 'Sunny', 'Velvet', 'Wily', 'Zippy',
];

/** Display only. Filters and score groups keep using the opaque reviewer key. */
export function reviewerLabel(alias: string): string {
  if (!alias) return 'Unattributed';
  const adjective = ADJECTIVES[Number.parseInt(alias.slice(0, 8), 16) % ADJECTIVES.length];
  const animal = animals[Number.parseInt(alias.slice(8), 16) % animals.length];
  return `${adjective} ${animal[0].toUpperCase()}${animal.slice(1)}`;
}

export async function loadAttribution(rows: FeedbackRow[], signal: AbortSignal): Promise<Map<string, Attribution>> {
  const actions = [...new Set(rows.map(row => row.actionId))];
  const results = await batches(actions.flatMap((reviewActionId): Call[] => [
    [`${FEEDBACK}getFeedbackReceived`, { reviewActionId }], [`${TRANSCRIPTIONS}getReviewActionsForChunk`, { reviewActionId }],
  ]), signal);
  const byAction = new Map(actions.map((key, i) => [key, { detail: results[2 * i], history: results[2 * i + 1] }]));
  const aliases = new Map<string, Promise<string>>();
  const encoder = new TextEncoder();
  function reviewerAlias(worker: string) {
    if (!worker) return '';
    let alias = aliases.get(worker);
    if (!alias) {
      alias = crypto.subtle.digest('SHA-256', encoder.encode(`babel-helper/review-analytics/v1:${worker}`))
        .then(digest => Array.from(new Uint8Array(digest, 0, 8), byte => byte.toString(16).padStart(2, '0')).join(''));
      aliases.set(worker, alias);
    }
    return alias;
  }
  const entries = await Promise.all(rows.map(async row => {
    const { detail, history } = byAction.get(row.actionId)!;
    const parsed = parseHistory(history.data);
    const issue = detail.error || history.error || (!Array.isArray(history.data) ? 'Unexpected chunk history from Babel.' : '');
    const attribution = issue ? { author: '', issue } : authorFor(row, detail.data, parsed);
    return [row.formId, {
      author: await reviewerAlias(attribution.author),
      history: await Promise.all(parsed.map(async ({ worker, created }) => ({ reviewer: await reviewerAlias(worker), created }))),
      issue: attribution.issue,
    }] as const;
  }));
  signal.throwIfAborted();
  return new Map(entries);
}

interface MetricSummary { average: number | null; median: number | null; count: number }
export interface FeedbackBucket extends MetricSummary { start: number; end: number }

export function feedbackMetrics(rows: FeedbackRow[], metric: string): MetricSummary {
  const hours: number[] = [];
  let count = 0, sum = 0;
  for (const row of rows) {
    let value: number | undefined;
    if (metric === 'turnaround') {
      const elapsed = (row.received - row.submitted) / HOUR;
      if (!Number.isFinite(elapsed) || elapsed < 0) continue;
      value = elapsed;
      hours.push(elapsed);
    } else if (metric === 'overall') {
      if (!row.ratings.size) continue;
      let total = 0;
      for (const score of row.ratings.values()) total += score;
      value = total / row.ratings.size;
    } else {
      value = row.ratings.get(metric);
      if (value === undefined) continue;
    }
    count++;
    sum += value;
  }
  hours.sort((a, b) => a - b);
  const median = hours.length ? (hours[hours.length >> 1] + hours[(hours.length - 1) >> 1]) / 2 : null;
  return { average: count ? sum / count : null, median, count };
}

export function feedbackTrend(rows: FeedbackRow[], metric: string, start: number, end: number, step: number): FeedbackBucket[] {
  const groups: FeedbackRow[][] = Array.from({ length: Math.ceil((end - start) / step) }, () => []);
  for (const row of rows) if (row.received >= start && row.received < end) {
    groups[Math.floor((row.received - start) / step)].push(row);
  }
  return groups.map((group, i) => ({
    ...feedbackMetrics(group, metric), start: start + i * step, end: Math.min(end, start + (i + 1) * step),
  }));
}

export function reviewerPerformance(rows: FeedbackRow[], attribution: ReadonlyMap<string, Attribution>, metric: string) {
  const groups = new Map<string, FeedbackRow[]>();
  for (const row of rows) {
    const reviewer = attribution.get(row.formId)?.author;
    if (!reviewer) continue;
    const group = groups.get(reviewer);
    if (group) group.push(row);
    else groups.set(reviewer, [row]);
  }
  return Array.from(groups, ([reviewer, rows]) => ({ reviewer, ...feedbackMetrics(rows, metric) }))
    .sort((a, b) => b.count - a.count);
}
