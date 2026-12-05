import { afterEach, describe, expect, it, vi } from "vitest";
import { SavedComputers } from "@/connection/saved-computers";
import { memorySecureStore } from "@/connection/storage";
import { seedQuery } from "../../../tools/lib/readiness";

const platformState = vi.hoisted(() => ({ OS: "web" as string }));

vi.mock("react-native", () => ({
	Platform: platformState,
}));

import { webRelayNameOverride } from "./web-relay-name";

const originalLocation = globalThis.location;

function setSearch(search: string): void {
	Object.defineProperty(globalThis, "location", {
		configurable: true,
		value: { search },
	});
}

afterEach(() => {
	platformState.OS = "web";
	if (originalLocation === undefined) {
		Reflect.deleteProperty(globalThis, "location");
	} else {
		Object.defineProperty(globalThis, "location", {
			configurable: true,
			value: originalLocation,
		});
	}
});

describe("webRelayNameOverride", () => {
	it("returns undefined when lo-relay-name is absent or blank on web", () => {
		platformState.OS = "web";
		setSearch("?lo-relay=http%3A%2F%2F127.0.0.1%3A9999&lo-relay-insecure=1");
		expect(webRelayNameOverride()).toBeUndefined();

		setSearch("?lo-relay-name=%20%20");
		expect(webRelayNameOverride()).toBeUndefined();
	});

	it("returns the trimmed display name on web when lo-relay-name is present", () => {
		platformState.OS = "web";
		setSearch(
			"?lo-relay=http%3A%2F%2F127.0.0.1%3A9999&lo-relay-name=%20Mac%20Studio%20",
		);
		expect(webRelayNameOverride()).toBe("Mac Studio");
	});

	it("returns undefined on native platforms even when location carries lo-relay-name", () => {
		setSearch("?lo-relay-name=Mac+Studio");
		platformState.OS = "ios";
		expect(webRelayNameOverride()).toBeUndefined();
		platformState.OS = "android";
		expect(webRelayNameOverride()).toBeUndefined();
	});

	it("seedQuery omits lo-relay-name when unset and includes it when provided", () => {
		const plain = new URLSearchParams(seedQuery("http://127.0.0.1:4321", "pw"));
		expect([...plain.keys()].sort()).toEqual([
			"lo-relay",
			"lo-relay-insecure",
			"lo-relay-password",
		]);

		const named = new URLSearchParams(
			seedQuery("http://127.0.0.1:4321", "pw", "Mac Studio"),
		);
		expect(named.get("lo-relay-name")).toBe("Mac Studio");
	});

	it("SavedComputers.rememberCustom stores the custom display name when provided", async () => {
		const computers = new SavedComputers(memorySecureStore());
		const entry = await computers.rememberCustom({
			baseUrl: "http://127.0.0.1:4321",
			allowInsecure: true,
			name: "Mac Studio",
		});
		expect(entry.name).toBe("Mac Studio");
	});
});
