import { afterEach, describe, expect, it, vi } from "vitest";
import {
	MAX_DISPLAY_NAME_CHARS,
	SavedComputers,
} from "@/connection/saved-computers";
import { memorySecureStore } from "@/connection/storage";
import { seedQuery } from "../../../tools/lib/readiness";

const platformState = vi.hoisted(() => ({ OS: "web" as string }));

vi.mock("react-native", () => ({
	Platform: platformState,
}));

import { readSavedComputers, rememberLiveComputer } from "./tunnel-storage";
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
	it("returns undefined when lo-relay is absent or blank even if lo-relay-name is set", () => {
		platformState.OS = "web";
		setSearch("?lo-relay-name=Spoofed+Mac");
		expect(webRelayNameOverride()).toBeUndefined();

		setSearch("?lo-relay=&lo-relay-name=Spoofed+Mac");
		expect(webRelayNameOverride()).toBeUndefined();

		setSearch("?lo-relay=%20%20&lo-relay-name=Spoofed+Mac");
		expect(webRelayNameOverride()).toBeUndefined();
	});

	it("returns undefined when lo-relay-name is absent or blank on web", () => {
		platformState.OS = "web";
		setSearch("?lo-relay=http%3A%2F%2F127.0.0.1%3A9999&lo-relay-insecure=1");
		expect(webRelayNameOverride()).toBeUndefined();

		setSearch("?lo-relay=http%3A%2F%2F127.0.0.1%3A9999&lo-relay-name=%20%20");
		expect(webRelayNameOverride()).toBeUndefined();
	});

	it("returns the trimmed display name on web when both lo-relay and lo-relay-name are set", () => {
		platformState.OS = "web";
		setSearch(
			"?lo-relay=http%3A%2F%2F127.0.0.1%3A9999&lo-relay-name=%20Mac%20Studio%20",
		);
		expect(webRelayNameOverride()).toBe("Mac Studio");
	});

	it("clamps names longer than 120 characters and strips ASCII control characters", () => {
		platformState.OS = "web";
		const longName = "A".repeat(MAX_DISPLAY_NAME_CHARS + 35);
		setSearch(
			`?lo-relay=http%3A%2F%2F127.0.0.1%3A9999&lo-relay-name=${encodeURIComponent(longName)}`,
		);
		expect(webRelayNameOverride()).toBe("A".repeat(MAX_DISPLAY_NAME_CHARS));

		setSearch(
			`?lo-relay=http%3A%2F%2F127.0.0.1%3A9999&lo-relay-name=${encodeURIComponent("Mac\u0000\u0007\nStudio\u001f\u007f")}`,
		);
		expect(webRelayNameOverride()).toBe("MacStudio");

		setSearch(
			`?lo-relay=http%3A%2F%2F127.0.0.1%3A9999&lo-relay-name=${encodeURIComponent("\u0000\r\n\t\u007f")}`,
		);
		expect(webRelayNameOverride()).toBeUndefined();
	});

	it("returns undefined on native platforms even when location carries lo-relay and lo-relay-name", () => {
		setSearch(
			"?lo-relay=http%3A%2F%2F127.0.0.1%3A9999&lo-relay-name=Mac+Studio",
		);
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

	it("rememberLiveComputer forwards name into the saved custom computer record", async () => {
		platformState.OS = "web";
		const entry = await rememberLiveComputer(
			{
				mode: "custom",
				baseUrl: "http://127.0.0.1:4329",
				allowInsecure: true,
			},
			{ name: "Mac Studio" },
		);
		expect(entry?.name).toBe("Mac Studio");
		const saved = await readSavedComputers();
		expect(
			saved.find(
				(c) =>
					c.transport === "custom" && c.baseUrl === "http://127.0.0.1:4329",
			)?.name,
		).toBe("Mac Studio");
	});
});
