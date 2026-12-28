/**
 * Pure timing constants mirroring `CONNECTOR_WAIT` (`features/auth/connector-wait.ts`)
 * without importing that module's React Native (`AppState`) graph into Node tests.
 * Bound to `CONNECTOR_WAIT` by `cloud-target.test.ts` so they cannot drift.
 */
export const CONNECTOR_WAIT = {
	probeTimeoutMs: 4_000,
	pollMs: 4_000,
} as const;
