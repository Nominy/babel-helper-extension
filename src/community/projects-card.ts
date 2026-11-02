/**
 * The Community Center card in Babel's Projects grid. It is built from the classes of Babel's own
 * "Getting started" card (captured on dashboard.babel.audio/projects) so it looks like one of them.
 */
export const COMMUNITY_CARD_ATTRIBUTE = 'data-babel-helper-community-card';
/** Babel's projects list; also the anchor of Babel's onboarding tour. */
export const PROJECTS_GRID_SELECTOR = '[data-training-target="projects-list"]';
export const COMMUNITY_CARD_TITLE = 'Центр сообщества Babel Helper';

const CARD_CLASS = 'text-card-foreground shadow-sm w-full text-left hover:bg-accent/50 focus-visible:outline-none ' +
  'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ' +
  'disabled:pointer-events-none aria-disabled:pointer-events-none group flex h-full flex-col rounded-2xl border ' +
  'border-solid bg-card transition-all duration-200 hover:border-primary/30';
const CARD_SUMMARY = 'Новости, ваши расширения, проверки, настройки и инструкции — всё в одном месте.';

export function isProjectsPage(location: Pick<Location, 'origin' | 'pathname'>): boolean {
  return location.origin === 'https://dashboard.babel.audio' && /^\/projects\/?$/.test(location.pathname);
}

function buildCard(doc: Document, iconUrl: string, onOpen: (card: HTMLElement) => void): HTMLElement {
  const card = doc.createElement('button');
  card.type = 'button';
  card.className = CARD_CLASS;
  card.setAttribute(COMMUNITY_CARD_ATTRIBUTE, '');
  card.setAttribute('aria-haspopup', 'dialog');
  const row = doc.createElement('div');
  row.className = 'flex flex-1 items-center gap-4 p-5 sm:p-6';
  const copy = doc.createElement('div');
  copy.className = 'min-w-0 flex-1';
  const title = doc.createElement('h3');
  title.className = 'text-xl font-semibold leading-snug tracking-tight text-foreground';
  title.textContent = COMMUNITY_CARD_TITLE;
  const summary = doc.createElement('p');
  summary.className = 'mt-1 text-[13px] leading-relaxed text-muted-foreground';
  summary.textContent = CARD_SUMMARY;
  copy.append(title, summary);
  const thumbnail = doc.createElement('div');
  thumbnail.className = 'relative h-[68px] w-[120px] shrink-0 overflow-hidden rounded-lg';
  // White behind the white icon, fading to Babel's own page colour at the edges, so the tile blends into the card.
  thumbnail.style.background = 'radial-gradient(ellipse at center, #fff 40%, hsl(var(--background)) 100%)';
  const icon = doc.createElement('img');
  icon.alt = '';
  icon.src = iconUrl;
  icon.setAttribute('style', 'position:absolute;inset:0;margin:auto;width:56px;height:56px;border-radius:8px;background:#fff');
  thumbnail.append(icon);
  row.append(copy, thumbnail);
  card.append(row);
  card.addEventListener('click', () => onOpen(card));
  return card;
}

/** Babel's own info cards ("Getting started") are buttons; projects are links. The card goes after them. */
function anchorIn(grid: Element): Element | null {
  let anchor: Element | null = null;
  for (const child of Array.from(grid.children)) {
    if (child.tagName === 'BUTTON' && !child.hasAttribute(COMMUNITY_CARD_ATTRIBUTE)) anchor = child;
  }
  return anchor;
}

export interface CommunityCardController {
  /** Inserts or repositions the card once; returns it, or null when Babel's grid is absent. */
  ensure(): HTMLElement | null;
  dispose(): void;
}

/**
 * Keeps one card in Babel's Projects grid while the Projects page is open. Babel re-renders and
 * replaces the grid; the observer re-inserts the same card. Without the grid nothing is shown.
 */
export function createCommunityCardController(options: {
  document: Document;
  MutationObserver: typeof MutationObserver;
  iconUrl: string;
  onOpen(card: HTMLElement): void;
}): CommunityCardController {
  const doc = options.document;
  let card: HTMLElement | null = null;
  let observer: MutationObserver | null = null;
  let scheduled = false;
  let disposed = false;

  function ensure(): HTMLElement | null {
    if (disposed) return null;
    const grid = doc.querySelector(PROJECTS_GRID_SELECTOR);
    for (const stale of Array.from(doc.querySelectorAll(`[${COMMUNITY_CARD_ATTRIBUTE}]`))) {
      if (stale !== card || stale.parentElement !== grid) stale.remove();
    }
    if (!grid) return null;
    card ??= buildCard(doc, options.iconUrl, options.onOpen);
    const anchor = anchorIn(grid);
    const reference = anchor ? anchor.nextElementSibling : grid.firstElementChild;
    if (reference !== card) grid.insertBefore(card, reference);
    return card;
  }

  const schedule = () => {
    if (scheduled || disposed) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      ensure();
    });
  };

  observer = new options.MutationObserver(schedule);
  // Babel swaps the whole page body on navigation and filter changes, so the owner of the grid is body.
  observer.observe(doc.body ?? doc.documentElement, { childList: true, subtree: true });
  ensure();

  return {
    ensure,
    dispose() {
      if (disposed) return;
      disposed = true;
      observer?.disconnect();
      observer = null;
      card?.remove();
      card = null;
    }
  };
}
