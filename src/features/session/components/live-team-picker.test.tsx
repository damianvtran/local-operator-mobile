import { act, createElement, type ReactNode, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { CommandAck } from "@/contracts";
import { sessionProjectionSchema } from "@/contracts/schemas.ts";
import { sessionComposerErrorLine } from "@/features/session/composer-controls";
import { t } from "@/i18n";
import type { RelayEndpoints } from "@/relay";
import { installDomShim } from "@/testing/dom-shim";
import { fixtureBody } from "@/testing/fixture-relay";
import { CONTROL } from "@/ui/a11y";

/**
 * The Change team sheet, MOUNTED, during a running turn with an approval up —
 * the operator's report: "can't change the team either … should be like the
 * ui, can change team, model, effort at any point". The rows used to be
 * disabled under "Wait for the current turn to finish" whenever the frame was
 * streaming or had a pending card. The owner applies `/team` at the next
 * inference boundary (`live-team.ts`, `TeamFrame`), so only this owner's own
 * in-flight switch may grey them.
 *
 * The DOM shim has no attributes, so the host primitives record the props they
 * were handed and a press calls the handler the platform would call.
 */
const host = vi.hoisted(() => ({
	pressables: [] as Record<string, unknown>[],
	texts: [] as string[],
	sheetVisible: [] as boolean[],
	/** Simulates `useModalExit` holding `Modal` open across `visible === false`. */
	renderClosedBody: false,
	sheetOnClose: undefined as (() => void) | undefined,
	sheetOnHidden: undefined as (() => void) | undefined,
	/** Live committed instances (pruned on unmount), immune to memo skips. */
	mountedRows: new Map<string, Record<string, unknown>>(),
	mountedTexts: new Map<string, string>(),
	mountedAlerts: new Map<string, Record<string, unknown>>(),
}));

const flatten = (node: unknown): string =>
	typeof node === "string" || typeof node === "number"
		? String(node)
		: Array.isArray(node)
			? node.map(flatten).join("")
			: "";

vi.mock("react-native", async () => {
	const { createElement: h, useLayoutEffect, useId } = await import("react");
	return {
		Platform: { OS: "ios", select: (o: Record<string, unknown>) => o.ios },
		View: (props: { children?: ReactNode }) => h("div", null, props.children),
		/* Track committed instances in layout effects (like DOM removal), never
		 * by mutating the map during render: a discarded intermediate render
		 * never runs passive effects and would leak an unmounted entry. */
		Text: (props: { children?: ReactNode }) => {
			const id = useId();
			const text = flatten(props.children);
			host.texts.push(text);
			useLayoutEffect(() => {
				host.mountedTexts.set(id, text);
				return () => {
					host.mountedTexts.delete(id);
				};
			});
			return h("span", null, props.children);
		},
		Pressable: (props: Record<string, unknown>) => {
			const id = useId();
			host.pressables.push(props);
			useLayoutEffect(() => {
				host.mountedRows.set(id, props);
				return () => {
					host.mountedRows.delete(id);
				};
			});
			return h("button", null, props.children as ReactNode);
		},
	};
});
vi.mock("@/ui/components/sheet", async () => {
	const { createElement: h } = await import("react");
	return {
		Sheet: (props: {
			visible: boolean;
			children?: ReactNode;
			onClose?: () => void;
			onHidden?: () => void;
		}) => {
			host.sheetVisible.push(props.visible);
			host.sheetOnClose = props.onClose;
			host.sheetOnHidden = props.onHidden;
			return props.visible || host.renderClosedBody
				? h("section", null, props.children)
				: null;
		},
	};
});
vi.mock("@/ui/components/alert", async () => {
	const { createElement: h, useLayoutEffect, useId } = await import("react");
	return {
		Alert: (props: Record<string, unknown> & { children?: ReactNode }) => {
			const id = useId();
			useLayoutEffect(() => {
				host.mountedAlerts.set(id, props);
				return () => {
					host.mountedAlerts.delete(id);
				};
			});
			return h("p", null, props.children);
		},
	};
});
vi.mock("@/ui/components/input", () => ({ Input: () => null }));

const { liveTeamFrame, liveTeamOwnerKey, liveTeamSwitchState, switchLiveTeam } =
	await import("@/features/session/live-team");
const { useLiveTeamPicker } = await import("./live-team-picker");
type Owner = NonNullable<Parameters<typeof useLiveTeamPicker>[0]>;

const accepted: CommandAck = {
	ok: true,
	detail: "Accepted",
	refused: false,
	tone: "success",
};

const rowFacts = (row: Record<string, unknown> | undefined) => ({
	disabled: row?.disabled === true,
	selected:
		(row?.accessibilityState as { selected?: boolean } | undefined)
			?.selected === true,
});

/** The captured live fixture: streaming, `running bash`, an approval pending. */
const busyFrame = () =>
	sessionProjectionSchema.parse({
		...(fixtureBody("sse/sse-projection-pending-approval.json") as object),
		effective_identity: { speaker: "", team: "", role_of_speaker: "" },
	});

async function mountWithRunningTurn(
	command: ReturnType<typeof vi.fn>,
	options?: { onSwitchStart?: () => void },
) {
	host.renderClosedBody = false;
	host.mountedRows.clear();
	host.mountedTexts.clear();
	host.mountedAlerts.clear();
	const projection = busyFrame();
	expect(projection.streaming).toBe(true);
	expect(projection.pending).not.toBeNull();
	const frame = liveTeamFrame(projection);
	// A running turn is still a readable owner, not an unknown one.
	expect(frame).toEqual({ team: "" });
	const initialTeam = frame?.team ?? "";
	const baseOwner = {
		scope: { revision: 1, tunnelId: "local", sessionId: projection.session_id },
		client: {
			command,
			startTargets: async () => ({
				degraded: false,
				teams: [{ name: "lopdev" }],
				agents: [],
			}),
		} as unknown as RelayEndpoints,
		pid: projection.pid,
		kind: projection.kind,
	};
	let currentOwner: Owner;
	let setTeamState: ((next: string) => void) | null = null;
	let picker!: ReturnType<typeof useLiveTeamPicker>;
	function Host() {
		const [team, setTeam] = useState(initialTeam);
		setTeamState = setTeam;
		const owner = useMemo<Owner>(
			() => ({
				...baseOwner,
				frame: { team },
				read: () => ({ team }),
			}),
			[team],
		);
		currentOwner = owner;
		picker = useLiveTeamPicker(owner, options);
		return picker.sheet;
	}
	const dom = installDomShim();
	const root = createRoot(dom.container as Element);
	await act(async () => root.render(createElement(Host)));
	expect(picker.row?.disabled).toBe(false);
	host.pressables.length = 0;
	host.texts.length = 0;
	await act(async () => picker.row?.onPress());
	// Let the roster read settle and the sheet repaint with its rows.
	await act(async () => {
		await Promise.resolve();
	});
	const rows = () =>
		new Map(
			host.pressables.map((props) => [
				props.accessibilityLabel as string,
				props,
			]),
		);
	/** The handler the platform would call on a tap of the row named `label`. */
	const press = async (label: string) => {
		const onPress = rows().get(label)?.onPress;
		if (typeof onPress !== "function") throw new Error(`no row ${label}`);
		await act(async () => {
			onPress();
			await Promise.resolve();
		});
	};
	return {
		rows,
		/** Rows currently mounted in the tree (including through exit). */
		mountedRows: () =>
			new Map(
				[...host.mountedRows.values()].map((props) => [
					props.accessibilityLabel as string,
					props,
				]),
			),
		mountedTexts: () => [...host.mountedTexts.values()],
		mountedAlerts: () =>
			[...host.mountedAlerts.values()] as {
				children?: ReactNode;
				action?: { label: string; testID?: string };
				severity?: string;
			}[],
		press,
		get owner() {
			return currentOwner;
		},
		picker: () => picker,
		visible: () => picker.visible,
		closeFromHook: async () => {
			await act(async () => {
				picker.close();
				await Promise.resolve();
			});
		},
		setFrameTeam: async (next: string) => {
			await act(async () => {
				setTeamState?.(next);
				await Promise.resolve();
			});
		},
		sheetClose: async () => {
			await act(async () => {
				host.sheetOnClose?.();
				await Promise.resolve();
			});
		},
		hidden: async () => {
			await act(async () => {
				host.sheetOnHidden?.();
				await Promise.resolve();
			});
		},
		openAgain: async () => {
			host.pressables.length = 0;
			host.texts.length = 0;
			await act(async () => picker.row?.onPress());
			await act(async () => {
				await Promise.resolve();
			});
		},
		dispose: async () => {
			await act(async () => root.unmount());
			host.renderClosedBody = false;
			host.mountedRows.clear();
			host.mountedTexts.clear();
			host.mountedAlerts.clear();
			dom.dispose();
		},
	};
}

describe("Change team during a running turn", () => {
	it("offers every other team while the turn streams with an approval up, and sends the switch", async () => {
		const command = vi.fn().mockResolvedValue(accepted);
		const view = await mountWithRunningTurn(command);
		try {
			const team = view.rows().get("lopdev");
			expect(team?.disabled).toBe(false);
			expect(
				view.rows().get(t("mobile.session.live_team.none"))?.disabled,
			).toBe(
				true, // the current binding, checked — not a turn gate
			);
			// The removed turn gate's sentence is gone from the sheet.
			expect(host.texts.join("\n").toLowerCase()).not.toContain("current turn");
			expect(view.visible()).toBe(true);
			await view.press("lopdev");
			expect(command).toHaveBeenCalledTimes(1);
			expect(command.mock.calls[0]?.[1]).toEqual({
				op: "slash_result",
				command: "team",
				args: "=lopdev",
			});
			/* Select closes the sheet in the SAME press (`opened.visible` false and
			 *  `<Sheet>` handed `visible={false}`). */
			expect(view.visible()).toBe(false);
			expect(host.sheetVisible.at(-1)).toBe(false);
		} finally {
			await view.dispose();
		}
	});

	it("closes the sheet IMMEDIATELY on select while the command is still pending (before ACK)", async () => {
		let finish: ((ack: CommandAck) => void) | undefined;
		const command = vi.fn(
			() =>
				new Promise<CommandAck>((resolve) => {
					finish = resolve;
				}),
		);
		const view = await mountWithRunningTurn(command);
		try {
			await view.press("lopdev");
			/* The command was sent and its ACK promise has NOT resolved: the sheet
			 *  must already be closed, never floating over a withdrawing keyboard. */
			expect(finish).toBeDefined();
			expect(command).toHaveBeenCalledTimes(1);
			expect(view.visible()).toBe(false);
			expect(host.sheetVisible.at(-1)).toBe(false);
			await act(async () => {
				finish?.(accepted);
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			expect(view.visible()).toBe(false);
		} finally {
			await act(async () => finish?.(accepted));
			await view.dispose();
		}
	});

	it("keeps the real module-level latch in live-team.ts against double-submit while closed or reopened", async () => {
		let finish: ((ack: CommandAck) => void) | undefined;
		const command = vi.fn(
			() =>
				new Promise<CommandAck>((resolve) => {
					finish = resolve;
				}),
		);
		const view = await mountWithRunningTurn(command);
		try {
			await view.press("lopdev");
			expect(command).toHaveBeenCalledTimes(1);
			expect(view.visible()).toBe(false);
			const key = liveTeamOwnerKey(view.owner);
			expect(liveTeamSwitchState(view.owner.client, key)?.kind).toBe("sending");

			/* Calling `switchLiveTeam` directly while `sending` (even to another
			 *  team) is ignored by `live-team.ts`'s real latch. */
			await act(async () => {
				void switchLiveTeam(view.owner, "other-team", [{ name: "lopdev" }]);
			});
			expect(command).toHaveBeenCalledTimes(1);

			/* Re-opening the sheet shows the latch's disabled row too. */
			await view.openAgain();
			expect(view.visible()).toBe(true);
			expect(view.rows().get("lopdev")?.disabled).toBe(true);
			expect(host.texts).toContain(t("mobile.session.live_team.sending"));

			await act(async () => {
				finish?.(accepted);
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			expect(command).toHaveBeenCalledTimes(1);
		} finally {
			await act(async () => finish?.(accepted));
			await view.dispose();
		}
	});

	it("surfaces a refused team switch on picker.error AFTER the closed sheet hides, and dismissError clears it", async () => {
		const command = vi.fn().mockResolvedValue({
			...accepted,
			ok: true,
			refused: true,
			tone: "danger",
			detail: "no such team",
		});
		const view = await mountWithRunningTurn(command);
		try {
			/* No error surfaced while the sheet is open and idle. */
			expect(view.picker().error).toBeNull();
			await view.press("lopdev");
			expect(view.visible()).toBe(false);
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			expect(command).toHaveBeenCalledTimes(1);
			expect(view.visible()).toBe(false);
			expect(view.picker().error).toBe("no such team");
			await act(async () => {
				view.picker().dismissError();
			});
			expect(view.picker().error).toBeNull();
			const key = liveTeamOwnerKey(view.owner);
			expect(liveTeamSwitchState(view.owner.client, key)).toBeNull();
		} finally {
			await view.dispose();
		}
	});

	it("keeps the exiting body frozen to the press instant on select (no sending/waiting repaint or checkmark jump)", async () => {
		let finish: ((ack: CommandAck) => void) | undefined;
		const command = vi.fn(
			() =>
				new Promise<CommandAck>((resolve) => {
					finish = resolve;
				}),
		);
		const view = await mountWithRunningTurn(command);
		const noneLabel = t("mobile.session.live_team.none");
		try {
			expect(rowFacts(view.mountedRows().get("lopdev"))).toEqual({
				disabled: false,
				selected: false,
			});
			expect(rowFacts(view.mountedRows().get(noneLabel))).toEqual({
				disabled: true, // pre-pick `checked` row
				selected: true,
			});

			// Simulate `useModalExit` holding the native modal open through exit.
			host.renderClosedBody = true;
			await view.press("lopdev");

			/* `onClose` happened in the same press, before the deferred ACK. */
			expect(finish).toBeDefined();
			expect(command).toHaveBeenCalledTimes(1);
			expect(view.picker().visible).toBe(false);
			expect(view.visible()).toBe(false);
			expect(host.sheetVisible.at(-1)).toBe(false);
			const key = liveTeamOwnerKey(view.owner);
			expect(liveTeamSwitchState(view.owner.client, key)?.kind).toBe("sending");

			// Exit window while store is `sending`: frozen pre-pick body.
			expect(view.mountedTexts()).not.toContain(
				t("mobile.session.live_team.sending"),
			);
			expect(view.mountedAlerts()).toHaveLength(0);
			expect(rowFacts(view.mountedRows().get("lopdev"))).toEqual({
				disabled: false,
				selected: false,
			});
			expect(rowFacts(view.mountedRows().get(noneLabel))?.selected).toBe(true);

			// ACK accepted -> store advances to `waiting` (frame still names no team).
			await act(async () => {
				finish?.(accepted);
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			expect(liveTeamSwitchState(view.owner.client, key)?.kind).toBe("waiting");

			// Still no `waiting` Alert / Check again and no change-disabled rows.
			expect(view.mountedTexts()).not.toContain(
				t("mobile.session.live_team.sending"),
			);
			expect(view.mountedAlerts()).toHaveLength(0);
			expect(rowFacts(view.mountedRows().get("lopdev"))).toEqual({
				disabled: false,
				selected: false,
			});
			expect(rowFacts(view.mountedRows().get(noneLabel))).toEqual({
				disabled: true,
				selected: true,
			});

			// SSE projection lands mid-exit: live `owner.frame.team` and `change` move,
			// yet the exiting body keeps the press instant's checkmark and rows.
			await view.setFrameTeam("lopdev");
			expect(view.owner.frame.team).toBe("lopdev");
			expect(liveTeamSwitchState(view.owner.client, key)).toBeNull();
			expect(rowFacts(view.mountedRows().get("lopdev"))).toEqual({
				disabled: false,
				selected: false,
			});
			expect(rowFacts(view.mountedRows().get(noneLabel))).toEqual({
				disabled: true,
				selected: true,
			});
			expect(view.mountedAlerts()).toHaveLength(0);

			// Exit finishes (`onHidden`): exiting body unmounts and next open is live.
			await view.hidden();
			expect(view.mountedRows().size).toBe(0);
			await view.openAgain();
			expect(view.visible()).toBe(true);
			expect(rowFacts(view.mountedRows().get("lopdev"))).toEqual({
				disabled: true, // now the genuinely bound team (`checked`)
				selected: true,
			});
			expect(rowFacts(view.mountedRows().get(noneLabel))).toEqual({
				disabled: false,
				selected: false,
			});
			expect(view.mountedAlerts()).toHaveLength(0);
			expect(view.mountedTexts()).not.toContain(
				t("mobile.session.live_team.sending"),
			);
		} finally {
			await act(async () => finish?.(accepted));
			await view.dispose();
		}
	});

	it("freezes non-select closes at the close instant for both idle and in-flight bodies", async () => {
		let finish: ((ack: CommandAck) => void) | undefined;
		const command = vi.fn(
			() =>
				new Promise<CommandAck>((resolve) => {
					finish = resolve;
				}),
		);
		const noneLabel = t("mobile.session.live_team.none");
		const idleView = await mountWithRunningTurn(command);
		try {
			/* Case 1: `change` is `null` at close instant; a later in-flight switch
			 * on the store must NOT repaint the closing body. */
			host.renderClosedBody = true;
			await idleView.closeFromHook();
			expect(idleView.visible()).toBe(false);
			expect(host.sheetOnClose).toBeTypeOf("function");
			expect(idleView.mountedAlerts()).toHaveLength(0);

			await act(async () => {
				void switchLiveTeam(idleView.owner, "lopdev", [{ name: "lopdev" }]);
			});
			expect(finish).toBeDefined();
			expect(idleView.mountedTexts()).not.toContain(
				t("mobile.session.live_team.sending"),
			);
			expect(rowFacts(idleView.mountedRows().get("lopdev"))).toEqual({
				disabled: false,
				selected: false,
			});
			await idleView.hidden();
			expect(idleView.mountedRows().size).toBe(0);
		} finally {
			await act(async () => finish?.(accepted));
			await idleView.dispose();
		}

		/* Case 2: `change` is `waiting` on screen at close instant; once closed,
		 * later resolution clears the store but the close snapshot holds until hidden. */
		const waitingView = await mountWithRunningTurn(command);
		host.renderClosedBody = true;
		try {
			await waitingView.press("lopdev");
			await act(async () => {
				finish?.(accepted);
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			await waitingView.openAgain();
			expect(waitingView.visible()).toBe(true);
			// While OPEN the sheet draws live state (the waiting Alert is shown).
			expect(
				waitingView
					.mountedAlerts()
					.some((a) => a.action?.testID === CONTROL.liveTeamCheckAgain),
			).toBe(true);

			await waitingView.sheetClose();
			expect(waitingView.visible()).toBe(false);

			// Mid-exit the projection lands and clears the `waiting` latch.
			await waitingView.setFrameTeam("lopdev");
			expect(
				liveTeamSwitchState(
					waitingView.owner.client,
					liveTeamOwnerKey(waitingView.owner),
				),
			).toBeNull();

			// Frozen to the close instant: the `waiting` Alert and pre-pick check stay.
			expect(
				waitingView
					.mountedAlerts()
					.some((a) => a.action?.testID === CONTROL.liveTeamCheckAgain),
			).toBe(true);
			expect(rowFacts(waitingView.mountedRows().get("lopdev")).selected).toBe(
				false,
			);
			expect(rowFacts(waitingView.mountedRows().get(noneLabel)).selected).toBe(
				true,
			);

			await waitingView.hidden();
			await waitingView.openAgain();
			expect(
				waitingView
					.mountedAlerts()
					.some((a) => a.action?.testID === CONTROL.liveTeamCheckAgain),
			).toBe(false);
			expect(rowFacts(waitingView.mountedRows().get("lopdev")).selected).toBe(
				true,
			);
		} finally {
			host.renderClosedBody = false;
			await waitingView.dispose();
		}
	});

	it("runs onSwitchStart before dispatch and never masks or resurfaces a team failure behind chipError", async () => {
		let chipError: string | null = "model refused";
		const order: string[] = [];
		const onSwitchStart = vi.fn(() => {
			order.push("onSwitchStart");
			chipError = null; // caller's `storedModel.clearSettingsError()`
		});
		const command = vi.fn(() => {
			order.push("command");
			return Promise.resolve({
				...accepted,
				refused: true,
				tone: "danger",
				detail: "no such team",
			} satisfies CommandAck);
		});
		const view = await mountWithRunningTurn(command, { onSwitchStart });
		const line = () =>
			sessionComposerErrorLine({
				pending: null,
				composerError: null,
				chipError,
				teamError: view.picker().error,
			});
		try {
			expect(line()).toBe("model refused");
			await view.press("lopdev");

			expect(onSwitchStart).toHaveBeenCalledTimes(1);
			expect(order.slice(0, 2)).toEqual(["onSwitchStart", "command"]);
			expect(chipError).toBeNull();
			expect(view.visible()).toBe(false);

			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			expect(view.picker().error).toBe("no such team");
			expect(line()).toBe("no such team");
			/* Even a stale chipError left by another caller cannot shadow it. */
			expect(
				sessionComposerErrorLine({
					pending: null,
					composerError: null,
					chipError: "model refused",
					teamError: view.picker().error,
				}),
			).toBe("no such team");

			await act(async () => {
				view.picker().dismissError();
			});
			expect(view.picker().error).toBeNull();
			expect(line()).toBeNull();
			expect(line()).toBeNull();
		} finally {
			await view.dispose();
		}
	});
});
