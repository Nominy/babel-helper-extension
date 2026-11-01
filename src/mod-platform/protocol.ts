export const MOD_API_VERSION = 1 as const;
export const CONTROLLER_PROTOCOL_VERSION = 1 as const;

export const BABEL_MOD_GLOBAL_NAME = 'BabelMods' as const;
export const BABEL_MOD_QUEUE_NAME = '__BABEL_MOD_QUEUE__' as const;
export const BABEL_MOD_CONTROLLER_EVENT = 'babel-mods:controller' as const;
export const BABEL_MOD_HOST_READY_EVENT = 'babel-mods:host-ready' as const;

const CONTROLLER_TRANSITION_TYPES = [
  'extension:start',
  'extension:ready',
  'extension:stop',
  'settings:update',
  'session:activate',
  'session:deactivate'
] as const;

export type ControllerTransitionType = (typeof CONTROLLER_TRANSITION_TYPES)[number];

/**
 * The controller channel is deliberately data-only. Functions and object
 * identities belong to the MAIN-world API and must never be put in detail.
 */
export interface ControllerTransition {
  readonly protocolVersion: typeof CONTROLLER_PROTOCOL_VERSION;
  readonly generation: number;
  readonly revision: number;
  readonly settingsRevision: number;
  readonly type: ControllerTransitionType;
  readonly reason: string;
  readonly settings?: unknown;
  readonly sessionToken?: string;
  readonly href?: string;
}

export interface HostReadyDetail {
  readonly protocolVersion: typeof CONTROLLER_PROTOCOL_VERSION;
  readonly apiVersion: typeof MOD_API_VERSION;
  readonly generation: number;
  readonly internalsVersion: string;
}

export function isControllerTransition(value: unknown): value is ControllerTransition {
  return (
    isRecord(value) &&
    value.protocolVersion === CONTROLLER_PROTOCOL_VERSION &&
    isCount(value.generation) &&
    isCount(value.revision) &&
    isCount(value.settingsRevision) &&
    (CONTROLLER_TRANSITION_TYPES as readonly unknown[]).includes(value.type) &&
    typeof value.reason === 'string' &&
    (value.href === undefined || typeof value.href === 'string') &&
    (value.sessionToken === undefined || typeof value.sessionToken === 'string')
  );
}

export function isHostReadyDetail(value: unknown): value is HostReadyDetail {
  return (
    isRecord(value) &&
    value.protocolVersion === CONTROLLER_PROTOCOL_VERSION &&
    value.apiVersion === MOD_API_VERSION &&
    isCount(value.generation) &&
    typeof value.internalsVersion === 'string'
  );
}

function isRecord(value: unknown): value is Record<PropertyKey, unknown> {
  return typeof value === 'object' && value !== null;
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
