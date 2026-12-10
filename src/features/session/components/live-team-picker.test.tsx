import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { CommandAck } from "@/contracts";
import { sessionProjectionSchema } from "@/contracts/schemas.ts";
import { t } from "@/i18n";
import type { RelayEndpoints } from "@/relay";
import { installDomShim } from "@/testing/dom-shim";
import { fixtureBody } from "@/testing/fixture-relay";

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
}));

const flatten = (node: unknown): string =>
	typeof node === "string" || typeof node === "number"
		? String(node)
		: Array.isArray(node)
			? node.map(flatten).join("")
			: "";

vi.mock("react-native", async () => {
	const { createElement: h } = await import("react");
	return {
		Platform: { OS: "ios", select: (o: Record<string, unknown>) => o.ios },
		View: (props: { children?: ReactNode }) => h("div", null, props.children),
		Text: (props: { children?: ReactNode }) => {
			host.texts.push(flatten(props.children));
			return h("span", null, props.children);
		},
		Pressable: (props: Record<string, unknown>) => {
			host.pressables.push(props);
			return h("button", null, props.children as ReactNode);
		},
	};
});
vi.mock("@/ui/components/sheet", async () => {
	const { createElement: h } = await import("react");
	return {
		Sheet: (props: { visible: boolean; children?: ReactNode }) =>
			props.visible ? h("section", null, props.children) : null,
	};
});
vi.mock("@/ui/components/alert", async () => {
	const { createElement: h } = await import("react");
	return {
		Alert: (props: { children?: ReactNode }) => h("p", null, props.children),
	};
});
vi.mock("@/ui/components/input", () => ({ Input: () => null }));

const { liveTeamFrame } = await import("@/features/session/live-team");
const { useLiveTeamPicker } = await import("./live-team-picker");
type Owner = NonNullable<Parameters<typeof useLiveTeamPicker>[0]>;

const accepted: CommandAck = {
	ok: true,
	detail: "Accepted",
	refused: false,
	tone: "success",
};

/** The captured live fixture: streaming, `running bash`, an approval pending. */
const busyFrame = () =>
	sessionProjectionSchema.parse({
		...(fixtureBody("sse/sse-projection-pending-approval.json") as object),
		effective_identity: { speaker: "", team: "", role_of_speaker: "" },
	});

async function mountWithRunningTurn(command: ReturnType<typeof vi.fn>) {
	const projection = busyFrame();
	expect(projection.streaming).toBe(true);
	expect(projection.pending).not.toBeNull();
	const frame = liveTeamFrame(projection);
	// A running turn is still a readable owner, not an unknown one.
	expect(frame).toEqual({ team: "" });
	const owner: Owner = {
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
		frame: frame as NonNullable<typeof frame>,
		read: () => liveTeamFrame(projection),
	};
	let picker!: ReturnType<typeof useLiveTeamPicker>;
	function Host() {
		picker = useLiveTeamPicker(owner);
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
		press,
		dispose: async () => {
			await act(async () => root.unmount());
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
			await view.press("lopdev");
			expect(command).toHaveBeenCalledTimes(1);
			expect(command.mock.calls[0]?.[1]).toEqual({
				op: "slash_result",
				command: "team",
				args: "=lopdev",
			});
		} finally {
			await view.dispose();
		}
	});

	it("keeps only its own in-flight switch as the latch (desktop parity)", async () => {
		let finish!: (ack: CommandAck) => void;
		const command = vi.fn(
			() =>
				new Promise<CommandAck>((resolve) => {
					finish = resolve;
				}),
		);
		const view = await mountWithRunningTurn(command);
		try {
			await view.press("lopdev");
			expect(view.rows().get("lopdev")?.disabled).toBe(true);
			expect(host.texts).toContain(t("mobile.session.live_team.sending"));
			await view.press("lopdev");
			expect(command).toHaveBeenCalledTimes(1);
			await act(async () => finish(accepted));
		} finally {
			await view.dispose();
		}
	});
});
