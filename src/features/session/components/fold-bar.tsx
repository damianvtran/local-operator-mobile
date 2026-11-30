import { TurnBar } from "@/features/session/components/turn-bar";
import type { FoldRun } from "@/features/session/fold-model";
import { foldBarId } from "@/ui/a11y";

/**
 * Legacy-named `FoldBar` delegating straight to the unified single-tier
 * `TurnBar` surface (no leading status glyph, no failure tally, high-contrast
 * active shimmer, inline trailing chevron, >=10s live elapsed clock).
 */
export interface FoldBarProps {
	foldKey: string;
	fold: FoldRun;
	open: boolean;
	onToggle: (open: boolean) => void;
	/** Optional turn-active override (defaults to `fold.running`). */
	turnActive?: boolean;
	activeStartedAtMs?: number;
}

export const FoldBar = ({
	foldKey,
	fold,
	open,
	onToggle,
	turnActive = fold.running,
	activeStartedAtMs,
}: FoldBarProps) => (
	<TurnBar
		turnKey={foldKey}
		barId={foldBarId(foldKey)}
		headline=""
		open={open}
		onToggle={onToggle}
		segmentActive={fold.running}
		turnActive={turnActive}
		activeStartedAtMs={activeStartedAtMs}
		facts={{
			steps: fold.actions.length,
			durationS: fold.durationS ?? 0,
			...(fold.failedCount > 0 ? { failed: fold.failedCount } : {}),
			...(fold.intents.length > 0 ? { intents: fold.intents } : {}),
			...(fold.singleFamily !== null
				? { singleFamily: fold.singleFamily }
				: {}),
			...(fold.running
				? {
						activeTool: fold.activeTool,
						initialElapsedS: fold.initialElapsedS,
					}
				: {}),
		}}
	/>
);
