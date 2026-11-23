import { errorMessage } from '../core/error-message';
import { isAudioEnhancementProgress, type AudioEnhancementChunk, type AudioEnhancementProgress } from '@nominy/babel-babel-runtime';

type ChromeEventLike<Listener> = {
  addListener: (listener: Listener) => void;
  removeListener?: (listener: Listener) => void;
};

type ChromePortLike = {
  onMessage: ChromeEventLike<(message: GoldDraftingAiBrokerPortMessage | null | undefined) => void>;
  onDisconnect: ChromeEventLike<() => void>;
  postMessage: (message: Record<string, unknown>) => void;
  disconnect: () => void;
};

type ChromeRuntimeLike = {
  connect: (extensionId: string, connectInfo: { name: string }) => ChromePortLike;
  sendMessage: (
    extensionId: string,
    message: Record<string, unknown>,
    responseCallback: (response: GoldDraftingAiBrokerResult | null | undefined) => void
  ) => void;
  lastError?: { message?: string };
};

declare const chrome: {
  runtime: ChromeRuntimeLike;
};

const AI_BROKER_EXTENSION_ID_ATTR = 'data-babel-gold-drafting-extension-id';

const GOLD_DRAFTING_PRODUCTION_EXTENSION_ID = 'difidgnhacblcogknnfbeedghjpccohh';
const AI_BROKER_EXTERNAL_MESSAGE_TYPE = 'babel-gold-drafting:ai-broker';
const AI_BROKER_PORT_NAME = 'babel-gold-drafting:ai-broker-port';
const AI_BROKER_CLIENT_BUILD = 'port-stream-postmortem-2026-06-23';
const AI_BROKER_CLIENT_BUILD_ATTR = 'data-babel-helper-ai-broker-build';
const AI_BROKER_VERSION = 1;
const GOLD_DRAFTING_BROKER_PORT_IDLE_TIMEOUT_MS = 20000;
const ENHANCE_AUDIO_PORT_IDLE_TIMEOUT_MS = 300000;
const UNREACHABLE_MESSAGE = "Couldn't reach Gold Drafting. Reload the page.";

type GoldDraftingAiBrokerOperation = 'ping' | 'transcribeSegment' | 'transcribeSegmentL0' | 'redistributeText' | 'punctuateText' | 'enhanceAudio' |
  GoldDraftingCommunityOperation;
/** Community Center operations: one-shot messages answered by Gold's background. */
export type GoldDraftingCommunityOperation = 'communityStatus' | 'settingsSchema' | 'settingsUpdate' | 'openOptions';

const BROKER_TIMEOUT_MS: Record<GoldDraftingAiBrokerOperation, number> = {
  ping: 5000,
  transcribeSegment: 300000,
  transcribeSegmentL0: 300000,
  redistributeText: 120000,
  punctuateText: 45000,
  enhanceAudio: 1800000,
  // Gold checks up to three servers with an ~8 s timeout each.
  communityStatus: 30000,
  settingsSchema: 5000,
  settingsUpdate: 10000,
  openOptions: 5000
};

const PROGRESS_EVENTS = ['accepted', 'capturing-audio', 'calling-backend', 'backend-waiting'];

type GoldDraftingAiBrokerPayload = {
  operation: GoldDraftingAiBrokerOperation;
  [key: string]: unknown;
};

type GoldDraftingAiBrokerResult = {
  ok: boolean;
  fallbackAllowed?: boolean;
  reason?: string;
  message?: string;
  [key: string]: unknown;
};

type GoldDraftingAiBrokerEvent = {
  type: 'event';
  message?: string;
  elapsedMs?: number;
} & ({
  event: 'accepted' | 'capturing-audio' | 'calling-backend' | 'backend-waiting';
  operation?: GoldDraftingAiBrokerOperation;
  progress?: AudioEnhancementProgress;
} | {
  event: 'enhancement-progress';
  operation: 'enhanceAudio';
  progress: AudioEnhancementProgress;
});

export function isGoldDraftingAiBrokerEvent(value: unknown): value is GoldDraftingAiBrokerEvent {
  if (typeof value !== 'object' || value === null) return false;
  const event = value as Partial<GoldDraftingAiBrokerEvent>;
  if (event.type !== 'event' || (event.message !== undefined && typeof event.message !== 'string') ||
      (event.elapsedMs !== undefined && (typeof event.elapsedMs !== 'number' || !Number.isFinite(event.elapsedMs) || event.elapsedMs < 0)) ||
      (event.operation !== undefined && !Object.prototype.hasOwnProperty.call(BROKER_TIMEOUT_MS, event.operation)) ||
      (event.progress !== undefined && !isAudioEnhancementProgress(event.progress))) return false;
  return event.event === 'enhancement-progress'
    ? event.operation === 'enhanceAudio' && isAudioEnhancementProgress(event.progress)
    : typeof event.event === 'string' && PROGRESS_EVENTS.includes(event.event);
}

type GoldDraftingAiBrokerPortMessage =
  | GoldDraftingAiBrokerEvent
  | AudioEnhancementChunk
  | {
      type: 'result';
      response: GoldDraftingAiBrokerResult | null | undefined;
      [key: string]: unknown;
    }
  | {
      type: 'error';
      response?: GoldDraftingAiBrokerResult | null | undefined;
      reason?: string;
      message?: string;
      fallbackAllowed?: boolean;
      [key: string]: unknown;
    };

type GoldDraftingAiBrokerOptions = {
  onEvent?: (event: GoldDraftingAiBrokerEvent) => void;
  onAudioChunk?: (chunk: AudioEnhancementChunk) => void;
  signal?: AbortSignal;
};

function failure(reason: string, message?: string, fallbackAllowed = true): GoldDraftingAiBrokerResult {
  return message === undefined ? { ok: false, reason, fallbackAllowed } : { ok: false, reason, message, fallbackAllowed };
}

const timeoutFailure = () => failure('gold-drafting-broker-timeout', 'Gold Drafting took too long. Try again.');

function publishGoldDraftingAiBrokerClientBuild(): void {
  if (typeof document === 'undefined' || !document.documentElement) {
    return;
  }

  document.documentElement.setAttribute(AI_BROKER_CLIENT_BUILD_ATTR, AI_BROKER_CLIENT_BUILD);
}

function readGoldDraftingExtensionId(): string {
  const extensionId = typeof document === 'undefined'
    ? ''
    : document.documentElement?.getAttribute(AI_BROKER_EXTENSION_ID_ATTR)?.trim();
  return extensionId || GOLD_DRAFTING_PRODUCTION_EXTENSION_ID;
}

publishGoldDraftingAiBrokerClientBuild();

function reportGoldDraftingAiBrokerFailure(
  payload: GoldDraftingAiBrokerPayload,
  extensionId: string,
  result: GoldDraftingAiBrokerResult
): void {
  console.error('[Babel Helper] Gold Drafting AI broker failed', {
    operation: payload.operation,
    extensionId,
    reason: result.reason || 'unknown',
    message: result.message || '',
    fallbackAllowed: result.fallbackAllowed !== false,
    response: result
  });
}

function normalizeBrokerResponse(response: GoldDraftingAiBrokerResult | null | undefined): GoldDraftingAiBrokerResult {
  if (!response || typeof response !== 'object') {
    return failure('invalid-gold-drafting-broker-response');
  }

  if (response.ok) {
    return response;
  }

  const reason = typeof response.reason === 'string' && response.reason.trim()
    ? response.reason.trim()
    : 'gold-drafting-broker-empty-error-response';
  return {
    ...response,
    ok: false,
    reason,
    message:
      typeof response.message === 'string' && response.message.trim()
        ? response.message.trim()
        : `Gold Drafting couldn't finish this request (${reason}).`,
    fallbackAllowed: response.fallbackAllowed !== false
  };
}

function brokerRequest(payload: GoldDraftingAiBrokerPayload): Record<string, unknown> {
  return { ...payload, type: AI_BROKER_EXTERNAL_MESSAGE_TYPE, version: AI_BROKER_VERSION };
}

async function requestGoldDraftingAiBrokerViaPort(
  extensionId: string,
  payload: GoldDraftingAiBrokerPayload,
  options: GoldDraftingAiBrokerOptions
): Promise<GoldDraftingAiBrokerResult | null> {
  let port: ChromePortLike;
  try {
    port = chrome.runtime.connect(extensionId, { name: AI_BROKER_PORT_NAME });
  } catch (error) {
    const result = failure('gold-drafting-broker-connect-failed', errorMessage(error));
    reportGoldDraftingAiBrokerFailure(payload, extensionId, result);
    return result;
  }

  return new Promise((resolve) => {
    let settled = false;
    let idleTimeoutId: number | null = null;
    const idleTimeoutMs = payload.operation === 'enhanceAudio'
      ? ENHANCE_AUDIO_PORT_IDLE_TIMEOUT_MS : GOLD_DRAFTING_BROKER_PORT_IDLE_TIMEOUT_MS;
    const abort = () => finish(failure('gold-drafting-broker-aborted', undefined, false));
    const timeoutId = window.setTimeout(() => finish(timeoutFailure()), BROKER_TIMEOUT_MS[payload.operation]);
    function resetIdleTimeout(activity: string): void {
      if (idleTimeoutId !== null) {
        window.clearTimeout(idleTimeoutId);
      }
      idleTimeoutId = window.setTimeout(() => finish(failure(
        'gold-drafting-broker-port-idle-timeout',
        `Gold Drafting stopped responding. Try again. (${payload.operation}: ${activity})`
      )), idleTimeoutMs);
    }

    const finish = (result: GoldDraftingAiBrokerResult, disconnectPort = true) => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timeoutId);
      options.signal?.removeEventListener('abort', abort);
      if (idleTimeoutId !== null) {
        window.clearTimeout(idleTimeoutId);
        idleTimeoutId = null;
      }
      const finalResult = result.ok
        ? result
        : {
            ...result,
            operation: payload.operation,
            extensionId,
            // Enhancement streams audio into the page, so no other path may take over midway.
            ...(payload.operation === 'enhanceAudio' ? { fallbackAllowed: false } : {})
          };
      if (!finalResult.ok) {
        reportGoldDraftingAiBrokerFailure(payload, extensionId, finalResult);
      }
      if (disconnectPort) {
        try {
          port.disconnect();
        } catch {
          // The port may already be closed by Chrome.
        }
      }
      resolve(finalResult);
    };

    try {
      if (options.signal?.aborted) {
        abort();
        return;
      }
      options.signal?.addEventListener('abort', abort, { once: true });
      resetIdleTimeout('listeners-attached');
      port.onMessage.addListener((message) => {
        if (settled) return;
        if (!message || typeof message !== 'object') {
          finish(failure('invalid-gold-drafting-broker-port-message'));
          return;
        }

        resetIdleTimeout(
          message.type === 'event' && typeof message.event === 'string'
            ? message.event
            : String(message.type || 'unknown-message')
        );

        if (message.type === 'event') {
          if (!isGoldDraftingAiBrokerEvent(message) ||
              (message.event === 'enhancement-progress' && payload.operation !== 'enhanceAudio')) {
            finish(failure('invalid-gold-drafting-broker-progress', 'Gold Drafting sent an unexpected update. Try again.', false));
            return;
          }
          try {
            options.onEvent?.(message);
          } catch (error) {
            console.error('[Babel Helper] Gold Drafting AI broker progress handler failed', {
              operation: payload.operation,
              extensionId,
              errorName: error instanceof Error ? error.name : '',
              errorMessage: errorMessage(error),
              error
            });
          }
          return;
        }

        if (message.type === 'audio-chunk' && payload.operation === 'enhanceAudio') {
          try {
            if (!options.onAudioChunk) throw new Error('Audio enhancement stream receiver is missing.');
            options.onAudioChunk(message);
          } catch (error) {
            finish(failure('invalid-audio-enhancement-stream', errorMessage(error), false));
          }
          return;
        }

        if (message.type === 'result') {
          finish(normalizeBrokerResponse(message.response));
          return;
        }

        if (message.type === 'error') {
          finish(normalizeBrokerResponse(message.response || failure(
            message.reason || 'gold-drafting-broker-error',
            message.message || "Gold Drafting couldn't finish this request.",
            message.fallbackAllowed !== false
          )));
          return;
        }

        finish(failure('unknown-gold-drafting-broker-port-message'));
      });

      port.onDisconnect.addListener(() => {
        finish(failure(
          'gold-drafting-broker-disconnected',
          chrome.runtime.lastError?.message || 'Lost connection to Gold Drafting. Try again.'
        ), false);
      });

      port.postMessage(brokerRequest(payload));
      resetIdleTimeout('request-posted');
    } catch (error) {
      finish(failure('gold-drafting-broker-port-error', errorMessage(error)));
    }
  });
}

async function requestGoldDraftingAiBrokerViaMessage(
  extensionId: string,
  payload: GoldDraftingAiBrokerPayload
): Promise<GoldDraftingAiBrokerResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: GoldDraftingAiBrokerResult) => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timeoutId);
      if (!result.ok) {
        reportGoldDraftingAiBrokerFailure(payload, extensionId, result);
      }
      resolve(result);
    };
    const timeoutId = window.setTimeout(() => finish(timeoutFailure()), BROKER_TIMEOUT_MS[payload.operation]);

    try {
      chrome.runtime.sendMessage(extensionId, brokerRequest(payload), (response) => {
        const runtimeError = chrome.runtime.lastError;
        finish(runtimeError
          ? failure('gold-drafting-broker-unavailable', runtimeError.message || "Gold Drafting isn't available. Check that it's enabled.")
          : normalizeBrokerResponse(response));
      });
    } catch (error) {
      finish(failure('gold-drafting-broker-error', errorMessage(error)));
    }
  });
}

export async function requestGoldDraftingAiBroker(
  payload: GoldDraftingAiBrokerPayload,
  options: GoldDraftingAiBrokerOptions = {}
): Promise<GoldDraftingAiBrokerResult | null> {
  publishGoldDraftingAiBrokerClientBuild();
  const extensionId = readGoldDraftingExtensionId();
  const runtime = typeof chrome === 'undefined' ? undefined : chrome.runtime;
  if (typeof runtime?.connect === 'function') {
    return requestGoldDraftingAiBrokerViaPort(extensionId, payload, options);
  }
  if (typeof runtime?.sendMessage !== 'function') {
    reportGoldDraftingAiBrokerFailure(payload, extensionId, failure('chrome-runtime-unavailable', UNREACHABLE_MESSAGE));
    return null;
  }
  if (payload.operation === 'enhanceAudio') {
    return failure('gold-drafting-streaming-port-unavailable', UNREACHABLE_MESSAGE, false);
  }
  return requestGoldDraftingAiBrokerViaMessage(extensionId, payload);
}

/** Community Center requests (and `ping`) as one-shot messages; Gold answers them without a task tab. */
export async function requestGoldDraftingCommunity(
  payload: { operation: 'ping' | GoldDraftingCommunityOperation; [key: string]: unknown }
): Promise<GoldDraftingAiBrokerResult> {
  publishGoldDraftingAiBrokerClientBuild();
  const extensionId = readGoldDraftingExtensionId();
  if (typeof chrome === 'undefined' || typeof chrome.runtime?.sendMessage !== 'function') {
    return failure('chrome-runtime-unavailable', UNREACHABLE_MESSAGE);
  }
  return requestGoldDraftingAiBrokerViaMessage(extensionId, payload);
}
