import type { createWarmSync } from "@/state/warm-sync";
import {
	attentionFromTaskPayload,
	type BackgroundClearDeps,
	BackgroundResult,
	BUDGET_MS,
	runBackgroundClear,
} from "./background-clear";
import { conversationPushFromData, pushDataObject } from "./payload";
import { runRegisteredBackgroundSessionReconcile } from "./session-banner-reconcile";

/** The existing task's jobs inside ONE 25 s OS budget, not another native task.
 *
 * On a computer `attention` wake three things happen against that SAME budget:
 *  1. Team Bridge badge refresh (`runBackgroundClear` — no longer clears computer
 *     banners from `count === 0`, so nothing races the per-banner reconciler);
 *  2. Computer delivered-banner reconcile via the live provider's registered
 *     reconciler (own `AbortController` cut at the remaining budget, no keystore
 *     unlock and no Team Bridge scope needed);
 *  3. Warm-list/prefetch sync (`sync.pushed`), which gets ONLY the remaining
 *     milliseconds of the original budget.
 *
 * Concurrent (1) and (2) run together so a slow Bridge store read cannot starve
 * computer banner reconciliation of the budget. No provider/credentials are
 * opened here: an unregistered/locked headless wake leaves the reconciler a
 * no-op (`false`) and falls back to warm sync's existing admission gates. */
export async function runBackgroundPushRefresh(
	payload: unknown,
	deps: BackgroundClearDeps,
	sync: Pick<ReturnType<typeof createWarmSync>, "pushed">,
	budgetMs = BUDGET_MS,
): Promise<BackgroundResult> {
	const deadline = Date.now() + budgetMs;
	const remainingMs = () => Math.max(0, deadline - Date.now());
	let cleared: BackgroundResult = BackgroundResult.NoData;
	try {
		const attention = attentionFromTaskPayload(payload);
		if (attention) {
			const budgetLeft = remainingMs();
			const [clearResult, reconciled] = await Promise.all([
				runBackgroundClear(payload, deps, budgetLeft),
				runRegisteredBackgroundSessionReconcile(attention, budgetLeft).catch(
					() => false,
				),
			]);
			cleared = clearResult;
			const refreshed = await sync.pushed(
				{
					reason: "attention",
					computer: attention.computer,
				},
				remainingMs(),
			);
			return refreshed || reconciled ? BackgroundResult.NewData : cleared;
		}
		const data =
			payload && typeof payload === "object"
				? (payload as Record<string, unknown>).data
				: null;
		const record = pushDataObject(data);
		const completion = conversationPushFromData(data);
		if (record?.type !== "completion" || !completion?.computer)
			return BackgroundResult.NoData;
		const refreshed = await sync.pushed(
			{
				reason: "completion",
				computer: completion.computer,
				conversation: completion.conversation,
			},
			remainingMs(),
		);
		return refreshed ? BackgroundResult.NewData : BackgroundResult.NoData;
	} catch {
		// Best effort must never turn a locked wake into an auth/refusal surface.
		return cleared;
	}
}
