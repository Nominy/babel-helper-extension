import {
  feedbackMetrics, feedbackTrend, loadAttribution, loadFeedback, reviewerLabel, reviewerPerformance, REVIEW_PAGE_SIZE,
  type Attribution, type FeedbackRow, type ProjectFeedback,
} from '../core/review-analytics';
import { errorMessage } from '../core/error-message';
import { NATIVE_ROUTE_EVENT } from '../core/native-session';
import { feedbackGraph, reviewerDot, type GraphScale } from './review-analytics-graphs';

const ANCHOR = '[role="tab"][aria-controls$="-content-feedback"]';
const ROUTE = /^\/projects\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\/?$/i;
const DAY = 86_400_000;
const TAB = 'bh-review-analytics-tab';
const PANEL = 'bh-review-analytics';
const OVERLAY = 'data-bh-review-overlay';
const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

interface AnalyticsMount {
  anchor: HTMLButtonElement;
  tab: HTMLButtonElement;
  panel: HTMLElement;
  dispose(): void;
}

interface TaskRow {
  row: HTMLTableRowElement;
  author: HTMLTableCellElement;
  detail: HTMLElement;
  source: FeedbackRow;
  attribution?: Attribution;
}

type SortDirection = 'ascending' | 'descending';
interface TableSort<K> { key: K; direction: SortDirection }
interface Column<K> { label: string; key?: K; descendingFirst?: boolean }
type ReviewerColumn = 'name' | 'average' | 'count';
type SubmissionColumn = 'submitted' | 'received' | 'author';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, copy = '', className = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (copy) node.textContent = copy;
  if (className) node.className = className;
  return node;
}

function option(value: string, label: string) {
  const node = element('option', label);
  node.value = value;
  return node;
}

function field(label: string, control: HTMLElement) {
  const node = element('label');
  const caption = element('span', label);
  caption.id = `${PANEL}-${label.toLowerCase().replace(/ /g, '-')}`;
  control.setAttribute('aria-labelledby', caption.id);
  node.append(caption, control);
  return node;
}

function updateOptions(select: HTMLSelectElement, items: [string, string][]) {
  if (select.options.length === items.length && items.every(([value], i) => select.options[i].value === value)) {
    for (const [i, [, label]] of items.entries()) if (select.options[i].text !== label) select.options[i].text = label;
    return;
  }
  const value = select.value;
  select.replaceChildren(...items.map(([key, label]) => option(key, label)));
  if (items.some(([key]) => key === value)) select.value = value;
}

function table<K extends string>(headings: Column<K>[], sort: TableSort<K>, onSort: () => void) {
  const container = element('div');
  const node = element('table');
  const row = node.createTHead().insertRow();
  let sortedHeader: HTMLTableCellElement | undefined;
  for (const { label, key, descendingFirst } of headings) {
    const th = element('th');
    th.scope = 'col';
    if (key === undefined) th.textContent = label;
    else {
      if (sort.key === key) {
        th.setAttribute('aria-sort', sort.direction);
        sortedHeader = th;
      }
      const button = element('button', label, 'bh-ra-sort');
      button.type = 'button';
      button.addEventListener('click', () => {
        sort.direction = sort.key === key ? (sort.direction === 'ascending' ? 'descending' : 'ascending')
          : descendingFirst ? 'descending' : 'ascending';
        sort.key = key;
        sortedHeader?.removeAttribute('aria-sort');
        th.setAttribute('aria-sort', sort.direction);
        sortedHeader = th;
        onSort();
      });
      th.append(button);
    }
    row.append(th);
  }
  container.append(node);
  return { container, node, headers: row.cells, body: node.createTBody() };
}

function mountAnalytics(anchor: HTMLButtonElement, projectId: string): AnalyticsMount {
  const tabList = anchor.parentElement!;
  const root = tabList.parentElement!.parentElement!;
  const tab = element('button', 'Review Analytics', anchor.className);
  tab.id = TAB;
  tab.type = 'button';
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-controls', PANEL);
  tab.setAttribute('data-orientation', 'horizontal');
  const panel = element('section');
  panel.id = PANEL;
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', TAB);
  panel.tabIndex = 0;
  const windowSelect = element('select'), reviewer = element('select'), graphMetric = element('select'), metric = element('select');
  const search = element('input'), atLeast = element('input');
  search.type = 'search';
  search.placeholder = 'Notes or task ID';
  atLeast.type = 'number';
  atLeast.step = 'any';
  atLeast.placeholder = 'Any';
  updateOptions(windowSelect, [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days']]);
  windowSelect.value = '30';
  updateOptions(graphMetric, [['overall', 'Overall score']]);
  const toolbar = element('header', '', 'bh-ra-toolbar');
  const period = field('Date range', windowSelect), metricControl = field('Metric', graphMetric);
  toolbar.append(element('h2', 'Review Analytics'), period, metricControl);
  const filters = element('details', '', 'bh-ra-disclosure');
  const filtersTitle = element('summary', 'Filters');
  const filterControls = element('div', '', 'bh-ra-filters');
  const scoreControl = field('Score category', metric), minimumControl = field('Minimum score', atLeast);
  filterControls.append(field('Search', search), field('Reviewer', reviewer), scoreControl, minimumControl);
  filters.append(filtersTitle, filterControls);

  const grid = element('div', '', 'bh-ra-grid');
  const trend = element('section', '', 'bh-ra-card');
  const stats = element('p', '', 'bh-ra-stats');
  const average = element('strong', 'Average —', 'bh-ra-average-key'), median = element('strong', '', 'bh-ra-median-key');
  const count = element('small');
  stats.append(average, median, count);
  const plot = element('div', '', 'bh-ra-trend');
  plot.append(element('p', 'Loading feedback…', 'bh-ra-empty'));
  const note = element('p', '', 'bh-ra-note');
  trend.append(element('h3', 'Feedback over time'), stats, plot, note);

  const comparison = element('section', '', 'bh-ra-card');
  const comparisonTitle = element('h3', 'Average scores by reviewer');
  const reviewerPlot = element('div', '', 'bh-ra-dot-plot');
  reviewerPlot.append(element('p', 'Waiting for feedback…', 'bh-ra-empty'));
  const reviewerSort: TableSort<ReviewerColumn> = { key: 'count', direction: 'descending' };
  const reviewerTable = table<ReviewerColumn>([
    { label: 'Reviewer', key: 'name' }, { label: 'Range' },
    { label: 'Average', key: 'average', descendingFirst: true },
    { label: 'Sample', key: 'count', descendingFirst: true },
  ], reviewerSort, renderComparison);
  reviewerTable.node.setAttribute('aria-label', 'Reviewer comparison');
  const coverage = element('div', '', 'bh-ra-coverage');
  const status = element('p', 'Loading feedback…');
  status.setAttribute('role', 'status');
  const more = element('button', 'Check more', 'bh-ra-button');
  more.type = 'button';
  more.disabled = true;
  coverage.append(status, more);
  comparison.append(comparisonTitle, reviewerPlot, coverage);
  grid.append(trend, comparison);

  const warning = element('p', '', 'bh-ra-warning');
  warning.hidden = true;
  const submissions = element('details', '', 'bh-ra-disclosure bh-ra-submissions');
  const submissionsTitle = element('summary', 'Submissions');
  const taskContent = element('div');
  const submissionSort: TableSort<SubmissionColumn> = { key: 'received', direction: 'descending' };
  const taskTable = table<SubmissionColumn>([
    { label: 'Submitted', key: 'submitted', descendingFirst: true },
    { label: 'Feedback received', key: 'received', descendingFirst: true },
    { label: 'L2 feedback author', key: 'author' }, { label: 'Feedback' },
  ], submissionSort, renderTasks);
  taskTable.container.className = 'bh-ra-table';
  taskTable.node.setAttribute('aria-label', 'Submissions');
  submissions.append(submissionsTitle, taskContent);
  panel.append(toolbar, filters, warning, grid, submissions);
  anchor.after(tab);
  root.append(panel);

  const binding = new AbortController(), listener = { signal: binding.signal };
  const attributions = new Map<string, Attribution>();
  const searchText = new Map<string, string>();
  const expanded = new Set<string>();
  const reviewerButtons = new Map<string, HTMLButtonElement>();
  const visibleTasks = new Map<string, TaskRow>();
  let data: ProjectFeedback | undefined;
  let plotWidth = 0;
  const plotResize = new ResizeObserver(([entry]) => {
    const width = Math.round(entry.contentRect.width);
    if (!width || width === plotWidth) return;
    plotWidth = width;
    if (data) renderTrend();
  });
  plotResize.observe(plot);
  let feedUntil = 0, limit = REVIEW_PAGE_SIZE, checked = 0, attributed = 0, filterTimer = 0;
  let eligible: FeedbackRow[] = [], matching: FeedbackRow[] = [], filtered: FeedbackRow[] = [];
  let loading: AbortController | undefined;
  let failure = '';
  let selection: { node: HTMLElement; tabindex: string | null } | undefined;
  for (const control of [windowSelect, graphMetric, search, reviewer, metric, atLeast]) control.disabled = true;

  function updateReviewerOptions() {
    const aliases = new Set<string>();
    checked = attributed = 0;
    for (const { formId } of eligible) {
      const item = attributions.get(formId);
      if (!item) continue;
      checked++;
      if (item.author) { attributed++; aliases.add(item.author); }
    }
    const options = Array.from(aliases, (alias): [string, string] => [alias, reviewerLabel(alias)]);
    options.sort((a, b) => a[1].localeCompare(b[1]));
    updateOptions(reviewer, [['', 'All reviewers'], ['unknown', 'Unattributed'], ...options]);
  }

  function paintStatus() {
    status.textContent = !data ? (failure ? 'Could not load feedback.' : 'Loading feedback…')
      : `${attributed}/${eligible.length} attributed${loading ? ' · checking…' : ` · ${checked} checked`}`;
    more.disabled = !failure && (!data || Boolean(loading) || checked >= eligible.length);
    more.textContent = failure ? 'Retry' : 'Check more';
    warning.textContent = [failure, data?.scoringIssue, data?.linkIssue].filter(Boolean).join(' ');
    warning.hidden = !warning.textContent;
    if (!data) {
      plot.firstElementChild!.textContent = failure ? 'Feedback unavailable.' : 'Loading feedback…';
      reviewerPlot.firstElementChild!.textContent = failure ? 'Reviewer data unavailable.' : 'Waiting for feedback…';
    }
  }

  function graphScale(maxHours: number): GraphScale {
    const key = graphMetric.value;
    const field = key === 'overall' ? data?.scores[0] : data?.scores.find(field => field.id === key);
    const values = field?.values.values();
    const scores = values ? Array.from(values) : [];
    const min = scores.length ? Math.min(...scores) : 0;
    const max = scores.length ? Math.max(...scores) : Math.max(1, maxHours);
    return { min, max: max > min ? max : min + 1, label: graphMetric.selectedOptions[0].text, unit: key === 'turnaround' ? ' h' : '' };
  }

  function renderTrend() {
    const key = graphMetric.value, isTime = key === 'turnaround';
    const days = Number(windowSelect.value), duration = days * DAY + 1;
    const buckets = feedbackTrend(filtered, key, feedUntil + 1 - duration, feedUntil + 1, Math.ceil(duration / (days === 7 ? 7 : 10)));
    const summary = feedbackMetrics(filtered, key);
    const scale = graphScale(Math.max(...buckets.map(bucket => Math.max(bucket.average ?? 0, bucket.median ?? 0))));
    average.textContent = `Average ${summary.average === null ? '—' : NUMBER.format(summary.average) + scale.unit}`;
    median.hidden = !isTime;
    if (isTime) median.textContent = `Median ${summary.median === null ? '—' : NUMBER.format(summary.median) + scale.unit}`;
    count.textContent = `n = ${summary.count}`;
    plot.replaceChildren(summary.count ? feedbackGraph(buckets, scale, isTime, plotWidth || plot.clientWidth || 724)
      : element('p', 'No matching feedback to graph.', 'bh-ra-empty'));
    const field = key === 'overall' ? data?.scores[0] : data?.scores.find(field => field.id === key);
    const labels = Array.from(field?.scaleLabels ?? [], ([score, label]) => `${score} ${label}`);
    const scaleNote = labels.length ? `${labels.join(' · ')}. ` : '';
    note.textContent = isTime ? 'From submission to feedback received.'
      : `${scaleNote}${key === 'overall' ? 'Equal-weight score, not Babel’s official grade.' : ''}`;
  }

  function syncReviewerSelection() {
    for (const [worker, button] of reviewerButtons) button.setAttribute('aria-pressed', String(worker === reviewer.value));
  }

  function renderComparison() {
    const key = graphMetric.value, isTime = key === 'turnaround';
    comparisonTitle.textContent = isTime ? 'Average feedback time by reviewer' : 'Average scores by reviewer';
    const groups = reviewerPerformance(matching, attributions, key).filter(group => group.count)
      .map(group => ({ ...group, name: reviewerLabel(group.reviewer) }));
    reviewerButtons.clear();
    if (!groups.length) {
      const message = !matching.length ? 'No matching feedback.' : checked ? 'No verified reviewers match.' : 'Verifying reviewers…';
      reviewerPlot.replaceChildren(element('p', message, 'bh-ra-empty'));
      return;
    }
    const scale = graphScale(Math.max(...groups.map(group => group.average ?? 0)));
    const direction = reviewerSort.direction === 'ascending' ? 1 : -1;
    groups.sort((a, b) => {
      switch (reviewerSort.key) {
        case 'name': return direction * a.name.localeCompare(b.name);
        case 'average': return direction * ((a.average ?? 0) - (b.average ?? 0));
        case 'count': return direction * (a.count - b.count);
      }
    });
    reviewerTable.headers[1].textContent = `${NUMBER.format(scale.min)}–${NUMBER.format(scale.max)}${scale.unit}`;
    const content = document.createDocumentFragment();
    for (const { reviewer: alias, name, average, count } of groups) {
      const item = element('tr');
      const pick = element('button', name, 'bh-ra-reviewer');
      pick.type = 'button';
      pick.title = name;
      pick.addEventListener('click', () => { reviewer.value = reviewer.value === alias ? '' : alias; applyReviewer(); });
      reviewerButtons.set(alias, pick);
      item.insertCell().append(pick);
      item.insertCell().append(reviewerDot(average, scale));
      item.insertCell().textContent = average === null ? '—' : NUMBER.format(average) + scale.unit;
      item.insertCell().textContent = NUMBER.format(count);
      content.append(item);
    }
    const scroll = reviewerPlot.scrollTop;
    reviewerTable.body.replaceChildren(content);
    if (reviewerPlot.firstChild !== reviewerTable.container) reviewerPlot.replaceChildren(reviewerTable.container);
    reviewerPlot.scrollTop = scroll;
    syncReviewerSelection();
  }

  function paintTask(entry: TaskRow) {
    const { source, author, detail } = entry;
    const attribution = attributions.get(source.formId);
    const label = attribution ? reviewerLabel(attribution.author) : 'Not checked';
    if (author.textContent !== label) author.textContent = label;
    if (!expanded.has(source.formId)) return;
    if (detail.hasChildNodes() && entry.attribution === attribution) return;
    entry.attribution = attribution;
    const lines: HTMLElement[] = [element('small', `Received ${DATE.format(source.received)} · ${source.actionId}`)];
    if (attribution?.issue) lines.push(element('p', attribution.issue));
    for (const field of data?.scores ?? []) if (source.ratings.has(field.id)) lines.push(element('p', `${field.label}: ${source.ratings.get(field.id)}`));
    for (const note of source.notes) lines.push(element('p', `${note.label}: ${note.value}`));
    const history = attribution?.history ?? [];
    if (history.length) lines.push(element('h4', 'L2 actions on the same chunk'));
    for (const review of history) {
      const name = element('span', reviewerLabel(review.reviewer));
      const line = element('p');
      line.append(name, Number.isFinite(review.created) ? ` · Opened ${DATE.format(review.created)}` : '');
      lines.push(line);
    }
    detail.replaceChildren(...lines);
  }

  function renderTasks() {
    submissionsTitle.textContent = `Submissions (${filtered.length})`;
    if (!submissions.open) return;
    const direction = submissionSort.direction === 'ascending' ? 1 : -1;
    const key = submissionSort.key;
    // The feed is newest feedback first. Sort the entire filtered set, not just the shown rows.
    let ordered = filtered;
    if (key === 'author') {
      ordered = filtered.map(row => {
        const alias = attributions.get(row.formId)?.author;
        return { row, name: alias ? reviewerLabel(alias) : '' };
      }).sort((a, b) => {
        if (!a.name || !b.name) return Number(Boolean(b.name)) - Number(Boolean(a.name));
        return direction * a.name.localeCompare(b.name);
      }).map(({ row }) => row);
    } else if (key !== 'received' || direction === 1) {
      ordered = [...filtered].sort((a, b) => direction * (a[key] - b[key]));
    }
    const next: HTMLTableRowElement[] = [], live = new Set<string>();
    for (const source of ordered.slice(0, limit)) {
      const { formId } = source;
      let entry = visibleTasks.get(formId);
      if (!entry) {
        const task = element('div');
        task.append(element('strong', DATE.format(source.submitted)));
        const destination = element('div');
        if (data?.projectName) {
          const link = element('a', 'Open task', 'bh-ra-link');
          link.href = `/transcription/${encodeURIComponent(data.projectName)}?reviewActionId=${encodeURIComponent(source.actionId)}&displayFeedback=true`;
          link.target = '_blank';
          link.rel = 'noopener';
          destination.append(link);
        } else destination.textContent = source.actionId;
        task.append(destination);
        const disclosure = element('details'), detail = element('div');
        disclosure.open = expanded.has(formId);
        disclosure.append(element('summary', 'View feedback'), detail);
        const row = element('tr');
        row.insertCell().append(task);
        row.insertCell().textContent = DATE.format(source.received);
        const author = row.insertCell();
        row.insertCell().append(disclosure);
        entry = { row, author, detail, source };
        const item = entry;
        disclosure.addEventListener('toggle', () => {
          if (disclosure.open) { expanded.add(formId); paintTask(item); }
          else expanded.delete(formId);
        });
        visibleTasks.set(formId, entry);
      }
      paintTask(entry);
      live.add(formId);
      next.push(entry.row);
    }
    for (const key of visibleTasks.keys()) if (!live.has(key)) visibleTasks.delete(key);
    const body = taskTable.body;
    if (body.rows.length !== next.length || next.some((row, i) => body.rows[i] !== row)) body.replaceChildren(...next);
    if (!filtered.length) {
      taskContent.replaceChildren(element('p', 'No submissions match these filters.'));
      return;
    }
    if (taskContent.firstChild !== taskTable.container) taskContent.replaceChildren(taskTable.container, moreTasks);
    moreTasks.hidden = filtered.length <= limit;
  }

  function applyReviewer() {
    const selected = reviewer.value;
    filtered = selected ? matching.filter(row => {
      const item = attributions.get(row.formId);
      return item && (item.author || 'unknown') === selected;
    }) : matching;
    const count = Number(Boolean(search.value.trim())) + Number(Boolean(metric.value)) + Number(Boolean(selected));
    filtersTitle.textContent = count ? `Filters · ${count} active` : 'Filters';
    syncReviewerSelection();
    renderTrend();
    renderTasks();
  }

  function applyFilters() {
    if (!data) return;
    const field = metric.value, minimum = atLeast.valueAsNumber;
    atLeast.disabled = !field;
    const words = search.value.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    matching = eligible.filter(row => {
      if (field) {
        const score = row.ratings.get(field);
        if (score === undefined || (Number.isFinite(minimum) && score < minimum)) return false;
      }
      if (!words.length) return true;
      let value = searchText.get(row.formId);
      if (value === undefined) {
        value = [row.actionId, ...row.notes.flatMap(note => [note.label, note.value])].join(' ').toLocaleLowerCase();
        searchText.set(row.formId, value);
      }
      return words.every(word => value!.includes(word));
    });
    applyReviewer();
    renderComparison();
  }

  function changeRange() {
    const start = feedUntil - Number(windowSelect.value) * DAY;
    eligible = data?.rows.filter(row => row.received >= start && row.received <= feedUntil) ?? [];
    updateReviewerOptions();
    applyFilters();
    paintStatus();
  }

  function initialize(next: ProjectFeedback) {
    data = next;
    feedUntil = Date.now();
    const first = data.scores[0];
    const comparable = first && data.scores.every(field => field.values.size === first.values.size
      && [...field.values.keys()].every(value => first.values.has(value)));
    const scores = data.scores.map((field): [string, string] => [field.id, field.label]);
    updateOptions(graphMetric, [...(comparable ? [['overall', 'Overall score'] as [string, string]] : []), ...scores, ['turnaround', 'Time to feedback']]);
    updateOptions(metric, [['', 'Any category'], ...scores]);
    scoreControl.hidden = minimumControl.hidden = !scores.length;
    for (const control of [windowSelect, graphMetric, search, reviewer, metric]) control.disabled = false;
    changeRange();
  }

  async function fetchPage() {
    if (loading) return;
    const controller = new AbortController();
    loading = controller;
    failure = '';
    paintStatus();
    try {
      if (!data) {
        const next = await loadFeedback(projectId, controller.signal);
        controller.signal.throwIfAborted();
        initialize(next);
      }
      const pending = eligible.filter(row => !attributions.has(row.formId)).slice(0, REVIEW_PAGE_SIZE);
      if (!pending.length) return;
      const completed = await loadAttribution(pending, controller.signal);
      controller.signal.throwIfAborted();
      for (const [key, item] of completed) attributions.set(key, item);
      const selected = reviewer.value;
      updateReviewerOptions();
      if (selected) applyReviewer();
      else renderTasks();
      renderComparison();
    } catch (error) {
      if (!controller.signal.aborted) failure = errorMessage(error);
    } finally {
      if (loading === controller) {
        loading = undefined;
        paintStatus();
      }
    }
  }

  function select(active: boolean) {
    if (!active && selection) {
      selection.node.setAttribute('aria-selected', 'true');
      if (selection.tabindex === null) selection.node.removeAttribute('tabindex');
      else selection.node.setAttribute('tabindex', selection.tabindex);
      selection = undefined;
    }
    if (active && !selection) {
      const native = tabList.querySelector<HTMLElement>('[role="tab"][data-state="active"]:not(#' + TAB + ')');
      if (native) {
        selection = { node: native, tabindex: native.getAttribute('tabindex') };
        native.setAttribute('aria-selected', 'false');
        native.tabIndex = -1;
      }
    }
    tab.setAttribute('aria-selected', String(active));
    tab.setAttribute('data-state', active ? 'active' : 'inactive');
    tab.tabIndex = active ? 0 : -1;
    root.toggleAttribute(OVERLAY, active);
    panel.hidden = !active;
    if (active) {
      if (filterTimer) {
        window.clearTimeout(filterTimer);
        filterTimer = 0;
        applyFilters();
      }
      if (!data || eligible.slice(0, REVIEW_PAGE_SIZE).some(row => !attributions.has(row.formId))) void fetchPage();
      else paintStatus();
    }
    if (!active) {
      loading?.abort();
      loading = undefined;
      window.clearTimeout(filterTimer);
    }
  }

  tab.addEventListener('click', () => select(true), listener);
  const onNative = (event: Event) => {
    const trigger = (event.target as Element).closest('[role="tab"]');
    if (trigger && trigger !== tab && trigger.parentElement === tabList) select(false);
  };
  for (const type of ['pointerdown', 'click', 'focusin']) tabList.addEventListener(type, onNative, { ...listener, capture: true });
  tabList.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const tabs = Array.from(tabList.querySelectorAll<HTMLButtonElement>(':scope > button[role="tab"]:not(:disabled)'));
    const from = tabs.indexOf(event.target as HTMLButtonElement);
    if (from < 0) return;
    const rtl = getComputedStyle(tabList).direction === 'rtl';
    const step = (event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0) * (rtl ? -1 : 1);
    const to = step ? (from + step + tabs.length) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
    if (to < 0 || (tabs[from] !== tab && tabs[to] !== tab)) return;
    event.preventDefault();
    event.stopPropagation();
    tabs[to].focus();
    tabs[to].click();
  }, { ...listener, capture: true });
  const moreTasks = element('button', 'Show more submissions', 'bh-ra-button');
  moreTasks.type = 'button';
  moreTasks.addEventListener('click', () => { limit += REVIEW_PAGE_SIZE; renderTasks(); }, listener);
  windowSelect.addEventListener('change', () => {
    limit = REVIEW_PAGE_SIZE;
    loading?.abort();
    loading = undefined;
    changeRange();
    if (eligible.slice(0, REVIEW_PAGE_SIZE).some(row => !attributions.has(row.formId))) void fetchPage();
  }, listener);
  reviewer.addEventListener('change', applyReviewer, listener);
  graphMetric.addEventListener('change', () => { renderTrend(); renderComparison(); }, listener);
  metric.addEventListener('change', applyFilters, listener);
  for (const filter of [atLeast, search]) filter.addEventListener('input', () => {
    window.clearTimeout(filterTimer);
    filterTimer = window.setTimeout(() => { filterTimer = 0; applyFilters(); }, 100);
  }, listener);
  submissions.addEventListener('toggle', renderTasks, listener);
  more.addEventListener('click', () => { void fetchPage(); }, listener);
  select(false);
  return { anchor, tab, panel, dispose() { binding.abort(); plotResize.disconnect(); select(false); tab.remove(); panel.remove(); } };
}

export function registerReviewAnalytics() {
  if (typeof window === 'undefined') return () => undefined;
  let projectId = '';
  let mounted: AnalyticsMount | undefined;
  let observer: MutationObserver | undefined;
  function mount() {
    const anchor = document.querySelector<HTMLButtonElement>(ANCHOR);
    if (anchor && mounted?.anchor === anchor && mounted.tab.isConnected && mounted.panel.isConnected) return;
    mounted?.dispose();
    mounted = undefined;
    if (anchor?.parentElement?.parentElement?.parentElement && projectId) mounted = mountAnalytics(anchor, projectId);
  }
  function refresh() {
    const next = ROUTE.exec(window.location.pathname)?.[1] ?? '';
    if (projectId === next) return;
    projectId = next;
    observer?.disconnect();
    mounted?.dispose();
    mounted = undefined;
    if (!projectId) return;
    observer ??= new MutationObserver(() => {
      if (mounted?.anchor.isConnected && mounted.tab.isConnected && mounted.panel.isConnected) return;
      mount();
    });
    observer.observe(document, { childList: true, subtree: true });
    mount();
  }
  const routeListener = new AbortController(), options = { signal: routeListener.signal };
  for (const event of [NATIVE_ROUTE_EVENT, 'popstate', 'pageshow']) window.addEventListener(event, refresh, options);
  (window as Window & { navigation?: EventTarget }).navigation?.addEventListener('currententrychange', refresh, options);
  refresh();
  return () => { routeListener.abort(); observer?.disconnect(); mounted?.dispose(); };
}
