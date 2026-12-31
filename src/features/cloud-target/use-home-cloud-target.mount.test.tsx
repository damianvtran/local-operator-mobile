/**
 * Mounted-hook regression for Designer B1 / React #185 (infinite Zustand loop):
 * `useHomeCloudTarget` must mount and re-render for BOTH signed-out and signed-in
 * states without unbounded renders, unbounded store dispatches or "Maximum update
 * depth exceeded" — and the harness includes a negative control reproducing the
 * OLD whole-store pattern so we prove this test genuinely catches the bug.
 */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	signedIn: false,
	cloudAvailable: true,
	phase: "signed-out",
	route: null as string | null,
}));

vi.mock("@/features/auth/connection-provider", () => {
	const state = () => ({ route: h.route, phase: h.phase });
	const conn = () => ({
		radientAccountId: h.signedIn ? "acc-mounted" : null,
		radientSignedIn: h.signedIn,
		radientAccessToken: async () => "tok",
		relay: () => null,
	});
	return {
		useConnection: () => conn(),
		useConnectionState: (sel: (s: ReturnType<typeof state>) => unknown) =>
			sel(state()),
	};
});

vi.mock("./use-cloud-capacity", () => ({
	useCloudCapacity: () => ({
		cloudAvailable: h.cloudAvailable,
		cloudReady: h.cloudAvailable,
		capacity: h.cloudAvailable
			? { enabled: true, eligible: true, funded: true, compute_modes: [] }
			: { enabled: false, eligible: false, funded: false, compute_modes: [] },
		client: {},
		refresh: async () => undefined,
	}),
}));

import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { DEFAULT_CLOUD_TARGET_STATE } from "./cloud-target";
import { useCloudTargetStore } from "./cloud-target-store";
import { useHomeCloudTarget } from "./use-home-cloud-target";

let dom: DomShim;
let root: ReturnType<typeof createRoot>;
let dispatchCalls = 0;
let originalDispatch: typeof useCloudTargetStore.getState extends never
	? never
	: ReturnType<typeof useCloudTargetStore.getState>["dispatch"];

beforeEach(() => {
	h.signedIn = false;
	h.cloudAvailable = true;
	h.phase = "signed-out";
	h.route = null;
	originalDispatch = useCloudTargetStore.getState().dispatch;
	dispatchCalls = 0;
	useCloudTargetStore.setState({
		machine: DEFAULT_CLOUD_TARGET_STATE,
		accountScopeId: null,
		hydrated: true,
		dispatch: (event) => {
			dispatchCalls += 1;
			originalDispatch(event);
		},
	});
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
	useCloudTargetStore.setState({ dispatch: originalDispatch });
});

describe("useHomeCloudTarget mounted store subscriptions (B1)", () => {
	it("adopts Faster when Radient sign-in finishes after Home mounted with no device", async () => {
		h.cloudAvailable = false;
		const Probe = () => {
			useHomeCloudTarget("same-draft", false);
			return null;
		};
		await act(async () => root.render(<Probe />));
		h.signedIn = h.cloudAvailable = true;
		await act(async () => root.render(<Probe />));
		expect(useCloudTargetStore.getState().machine.draftTarget).toEqual({
			kind: "cloud",
			computeMode: "fast",
		});
	});

	it.each(["auto", "ask", "wait"] as const)(
		"does not bypass %s when discovery found computers but no route was admitted",
		async (policy) => {
			h.signedIn = true;
			h.route = null;
			const Probe = () => {
				useHomeCloudTarget("draft", true);
				return null;
			};
			await act(async () => root.render(<Probe />));
			await act(async () => {
				const { dispatch } = useCloudTargetStore.getState();
				dispatch({ type: "policy_changed", policy, at: 0 });
				dispatch({
					type: "send_requested",
					draftKey: "draft",
					localConnected: false,
					cloudAvailable: true,
					at: 1,
				});
				dispatch({ type: "send_tick", at: 9000 });
			});
			const { machine } = useCloudTargetStore.getState();
			expect(machine.draftTarget?.kind).toBe("computer");
			expect(machine.fallbackPrompt?.phase).toBe(
				policy === "wait" ? "keep_waiting" : "asking",
			);
		},
	);

	it("switches the open unsent draft only on proven health failure, not a blip", async () => {
		h.signedIn = true;
		h.route = "tunnel-1";
		const Probe = () => {
			useHomeCloudTarget("same-draft", true);
			return null;
		};
		await act(async () => root.render(<Probe />));
		const probe = (at: number, ok: boolean) =>
			act(async () =>
				originalDispatch({
					type: "health_probe",
					at,
					ok,
					transportFailure: !ok,
				}),
			);
		await probe(0, true);
		await probe(4000, false);
		await probe(10000, false);
		expect(useCloudTargetStore.getState().machine.draftTarget?.kind).toBe(
			"computer",
		);
		await probe(16000, false);
		expect(useCloudTargetStore.getState().machine.draftTarget).toEqual({
			kind: "cloud",
			computeMode: "fast",
		});
	});

	it("signed-out mount + prop updates settles within bounded renders and dispatches", async () => {
		let renders = 0;
		const errors: unknown[] = [];
		const origError = console.error;
		console.error = (...args: unknown[]) => {
			errors.push(args);
			origError(...args);
		};
		const Probe = (props: { paired: boolean; draftKey: string }) => {
			renders += 1;
			const c = useHomeCloudTarget(props.draftKey, props.paired);
			return <span>{c.computeMode}</span>;
		};
		try {
			await act(async () => {
				root.render(<Probe paired={false} draftKey="draft-a" />);
				await new Promise((r) => setTimeout(r, 30));
			});
			await act(async () => {
				root.render(<Probe paired={true} draftKey="draft-a" />);
				await new Promise((r) => setTimeout(r, 30));
			});
			await act(async () => {
				root.render(<Probe paired={true} draftKey="draft-b" />);
				await new Promise((r) => setTimeout(r, 30));
			});
		} finally {
			console.error = origError;
		}
		const serializedErrors = JSON.stringify(errors);
		expect(serializedErrors).not.toContain("Maximum update depth");
		expect(serializedErrors).not.toContain("Minified React error #185");
		expect(renders).toBeLessThan(25);
		expect(dispatchCalls).toBeLessThan(15);
	});

	it("signed-in cloud-available mount and cloudAvailable→false transition stay bounded and clear cloud draft", async () => {
		h.signedIn = true;
		h.phase = "live";
		h.route = "tunnel-1";
		let renders = 0;
		const Probe = () => {
			renders += 1;
			const c = useHomeCloudTarget("draft-cloud", true);
			return <span>{c.isCloudTarget ? "cloud" : "local"}</span>;
		};
		await act(async () => {
			root.render(<Probe />);
			await new Promise((r) => setTimeout(r, 30));
		});
		expect(renders).toBeLessThan(25);
		expect(dispatchCalls).toBeLessThan(15);

		// Off-switch flips cloudAvailable false on a cloud draft: banner clears.
		await act(async () => {
			useCloudTargetStore.getState().dispatch({
				type: "preferred_target_selected",
				target: { kind: "cloud", computeMode: "fast" },
				at: Date.now(),
			});
		});
		const beforeFlip = dispatchCalls;
		h.cloudAvailable = false;
		await act(async () => {
			root.render(<Probe />);
			await new Promise((r) => setTimeout(r, 30));
		});
		expect(dispatchCalls - beforeFlip).toBeLessThan(10);
		expect(renders).toBeLessThan(40);
	});

	it("negative control: whole-store subscription + effect dispatch loop IS detected by harness", async () => {
		let renders = 0;
		let caught: unknown = null;
		const BadLoop = () => {
			renders += 1;
			const store = useCloudTargetStore();
			useEffect(() => {
				store.dispatch({
					type: "cloud_capacity",
					// Always change state, even when this test runs in isolation:
					// a first false→false write is intentionally a reducer no-op.
					cloudReady: !store.machine.cloudReady,
					at: renders,
				});
			}, [store]);
			return <span>{renders}</span>;
		};
		const origError = console.error;
		console.error = () => {};
		try {
			await act(async () => {
				root.render(<BadLoop />);
			});
		} catch (e) {
			caught = e;
		} finally {
			console.error = origError;
			try {
				await act(async () => root.unmount());
			} catch {
				// unmount after loop crash is allowed to throw
			}
			const freshContainer = (
				globalThis.document as unknown as {
					createElement: (tag: string) => unknown;
				}
			).createElement("div");
			root = createRoot(freshContainer as Element);
		}
		expect(caught !== null || renders > 50).toBe(true);
	});
});
