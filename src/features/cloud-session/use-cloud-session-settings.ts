import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
	CloudClient,
	CloudSessionSettings,
	CloudSettingChange,
} from "@/connection/cloud-client";
import type { ModelEntry } from "@/contracts";
import type { LiveTeamOwner } from "@/features/session/live-team";
import type { SessionRuntime } from "@/features/session/use-session";
import { t } from "@/i18n";
import { cloudSessionListStore } from "./cloud-session-list";

/** Only the adopted runner's catalogue grants a choice. The paired relay's
 * models, teams, slash commands and credentials never enter this lane. */
export function useCloudSessionSettings(
	client: CloudClient,
	account: string | null,
	sessionId: string,
	runtime: Pick<
		SessionRuntime,
		"projection" | "turnActionsReady" | "canActOnVisit" | "source"
	>,
) {
	const { projection, turnActionsReady, canActOnVisit, source } = runtime;
	const pid = projection?.pid;
	const active =
		!!account &&
		turnActionsReady &&
		!!pid &&
		!projection?.ended &&
		!projection?.degraded;
	const owner = useMemo(
		() => (active ? { account, sessionId, pid, client } : null),
		[active, account, sessionId, pid, client],
	);
	const [catalogue, setCatalogue] = useState<{
		owner: typeof owner;
		choices: CloudSessionSettings;
	} | null>(null);
	const [failure, setFailure] = useState<"model" | "effort" | null>(null);
	const [pending, setPending] = useState(false);
	const inFlight = useRef(false);
	const current = useRef({ owner, canActOnVisit, projection });
	current.current = { owner, canActOnVisit, projection };
	useEffect(() => {
		setFailure(null);
		setCatalogue(null);
		if (!owner) return;
		const controller = new AbortController();
		void owner.client.sessionSettings(owner.sessionId, controller.signal).then(
			(choices) => {
				if (!controller.signal.aborted && current.current.owner === owner)
					setCatalogue({ owner, choices });
			},
			() => {
				// Older gateways, sleeping runners and refused catalogues are read-only.
				// No retry or wake: a new live visit rechecks support.
			},
		);
		return () => controller.abort();
	}, [owner]);
	const choices =
		owner && catalogue?.owner === owner ? catalogue.choices : null;
	const models: ModelEntry[] = useMemo(
		() =>
			(choices?.models ?? [])
				.filter((m) => m.connected !== false)
				.map((m) => ({ ...m, name: m.name || m.label || m.model_id })),
		[choices],
	);
	const selected = models.find(
		(model) => model.selector === projection?.model_selector,
	);
	const efforts =
		choices && selected
			? (selected.efforts ?? projection?.effort_ladder ?? [])
			: [];
	const readable = useCallback(
		() =>
			!!owner &&
			current.current.owner === owner &&
			current.current.canActOnVisit() &&
			cloudSessionListStore.getState().accountId === owner.account,
		[owner],
	);
	const change = useCallback(
		async (value: CloudSettingChange) => {
			if (!readable() || inFlight.current)
				throw new Error("inactive settings visit");
			inFlight.current = true;
			setPending(true);
			setFailure(null);
			try {
				// Receipt is admission, not effective state. Only a projection can
				// change a selected chip or confirm a deferred team switch.
				await client.changeSessionSetting(sessionId, value);
			} finally {
				inFlight.current = false;
				setPending(false);
			}
		},
		[client, sessionId, readable],
	);
	const selectModel = (model: ModelEntry) => {
		if (
			!models.some(
				(m) => m.provider === model.provider && m.model_id === model.model_id,
			)
		)
			return;
		void change({ provider: model.provider, model_id: model.model_id }).catch(
			() => {
				if (readable()) setFailure("model");
			},
		);
	};
	const selectEffort = (effort: string) => {
		if (
			!efforts.length ||
			(effort !== "auto" && !efforts.includes(effort)) ||
			selected?.selector !== current.current.projection?.model_selector
		)
			return;
		void change({ effort }).catch(() => {
			if (readable()) setFailure("effort");
		});
	};
	const team = projection?.effective_identity?.team;
	const teams = choices?.teams;
	const teamOwner = useMemo<LiveTeamOwner | null>(() => {
		if (
			!owner ||
			!teams ||
			team === undefined ||
			!source.endpoints ||
			!pid ||
			(!team && !teams.length)
		)
			return null;
		return {
			client: source.endpoints,
			scope: { revision: -1, tunnelId: account, sessionId },
			pid,
			kind: "cloud",
			frame: { team },
			read: () => {
				const name = current.current.projection?.effective_identity?.team;
				return readable() && name !== undefined ? { team: name } : null;
			},
			cloud: {
				teams,
				select: async (name: string) => {
					if (name && !teams.some((entry) => entry.name === name))
						throw new Error("unlisted team");
					await change({ team: name });
				},
			},
		};
	}, [
		account,
		sessionId,
		source.endpoints,
		owner,
		teams,
		team,
		pid,
		readable,
		change,
	]);
	return {
		models,
		efforts,
		selectEffort,
		selectModel,
		teamOwner,
		pending,
		error:
			failure === "model"
				? t("mobile.session.chip.model_change_failed")
				: failure === "effort"
					? t("mobile.session.chip.effort_change_failed")
					: null,
	};
}
