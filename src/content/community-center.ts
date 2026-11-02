import bundledFeed from '../community/feed.json';
import { createGoldChannel, createReviewHelperChannel, isTaskTabOpen, openHelperOptions, readLineupPresence } from '../community/channels';
import { loadCommunityFeed, type LoadedCommunityFeed } from '../community/feed';
import { loadCommunityHealthRecord } from '../community/health';
import type { HelperSettingsPort } from '../community/helper-settings';
import { createQuestProgressStore } from '../community/skills';
import { createCommunityCardController, type CommunityCardController } from '../community/projects-card';
import { requestGoldDraftingCommunity } from '../services/gold-drafting-ai-broker';
import { openCommunityHub, type CommunityHub } from '../ui/community-hub-dialog';

export interface CommunityCenterOptions {
  helperVersion: string;
  helperExtensionId: string;
  /** Helper's icon as a web-accessible extension URL. */
  iconUrl: string;
  helperSettings: HelperSettingsPort;
}

export interface CommunityCenterMount {
  /** Shows or removes the Projects card; an open pop-up stays until the user closes it. */
  setCardVisible(visible: boolean): void;
  dispose(): void;
}

/** Loaded on Babel's Projects page only (see community-center-launcher.ts). */
export function mountCommunityCenter(options: CommunityCenterOptions): CommunityCenterMount {
  let card: CommunityCardController | null = null;
  let hub: CommunityHub | null = null;
  let feed: Promise<LoadedCommunityFeed> | null = null;
  let disposed = false;

  function openHub(returnFocus: HTMLElement): void {
    if (hub || disposed) return;
    const opened = openCommunityHub(document, {
      helperVersion: options.helperVersion,
      // One request per page; review-backend lets browsers cache the feed for five minutes.
      loadFeed: () => feed ??= loadCommunityFeed({ fetch: (url, init) => window.fetch(url, init), bundled: bundledFeed }),
      readLineup: () => readLineupPresence(document, { version: options.helperVersion, extensionId: options.helperExtensionId }),
      goldChannel: () => createGoldChannel(requestGoldDraftingCommunity),
      reviewHelperChannel: extensionId => createReviewHelperChannel(extensionId),
      helperSettings: { ...options.helperSettings, openOptions: () => openHelperOptions() },
      helperShortcuts: () => options.helperSettings.shortcuts(),
      loadHealth: () => loadCommunityHealthRecord(),
      skills: { store: createQuestProgressStore(), isTaskTabOpen: () => isTaskTabOpen() }
    }, returnFocus);
    hub = opened;
    void opened.closed.then(() => {
      if (hub === opened) hub = null;
    });
  }

  return {
    setCardVisible(visible) {
      if (disposed) return;
      if (visible && !card) {
        card = createCommunityCardController({
          document, MutationObserver: window.MutationObserver, iconUrl: options.iconUrl, onOpen: openHub
        });
      } else if (!visible && card) {
        card.dispose();
        card = null;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      card?.dispose();
      card = null;
      hub?.close();
      hub = null;
    }
  };
}
