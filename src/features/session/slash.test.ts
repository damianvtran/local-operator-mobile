import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import type { SlashCommand } from "@/contracts";
import {
	argumentHint,
	isKnownCommand,
	parseKnownSlashDraft,
	parseSlashDraft,
	slashQuery,
	withModelCommand,
} from "@/features/session/slash";

/**
 * The slash rules that decide how a draft is read: the trigger, the held-catalogue
 * check that separates a command from prose, and the argument hint the tray row
 * shows.
 */

const command = (
	name: string,
	overrides: Partial<SlashCommand> = {},
): SlashCommand => ({
	name,
	description: `${name} does a thing`,
	aliases: [],
	arguments: "none",
	...overrides,
});

const catalogue: SlashCommand[] = [
	command("rename", {
		description: "Rename this conversation",
		arguments: "required",
	}),
	command("review", {
		description: "Review the working tree",
		arguments: "optional",
	}),
	command("resume", { description: "Resume a past conversation" }),
	command("cost", { description: "Show spend" }),
];

describe("the slash trigger", () => {
	it("fires only on a leading slash, and only on one line", () => {
		expect(slashQuery("/re")).toBe("re");
		expect(slashQuery("/rename my session")).toBe("rename");
		// A slash inside a sentence is prose, and a multi-line draft is never a command.
		expect(slashQuery("see /re")).toBeNull();
		expect(slashQuery("/re\nmore")).toBeNull();
		expect(slashQuery("")).toBeNull();
	});

	it("takes only the first word as the filter, and the rest as the argument", () => {
		expect(parseSlashDraft("/rename my session")).toEqual({
			command: "rename",
			args: "my session",
		});
		expect(parseSlashDraft("/cost")).toEqual({ command: "cost", args: "" });
		expect(parseSlashDraft("not a command")).toBeNull();
	});
});

describe("the argument hint", () => {
	it("marks a required argument and leaves an optional one unmarked", () => {
		expect(argumentHint(command("rename", { arguments: "required" }))).toBe(
			"…",
		);
		expect(argumentHint(command("goal", { arguments: "optional" }))).toBeNull();
		expect(argumentHint(command("help"))).toBeNull();
	});
});

describe("the held-catalogue check", () => {
	const held: SlashCommand[] = [
		command("rename", { aliases: ["title"] }),
		command("help"),
	];
	it("recognizes model while the catalogue is loading without treating unknown commands as known", () => {
		expect(parseKnownSlashDraft("/model", [])).toEqual({
			command: "model",
			args: "",
		});
		expect(parseKnownSlashDraft("/model openai/example", [])).toEqual({
			command: "model",
			args: "openai/example",
		});
		expect(parseKnownSlashDraft("/unknown", [])).toBeNull();
	});
	it("offers model autocomplete while loading without duplicating a catalogue entry", () => {
		expect(withModelCommand([]).map((entry) => entry.name)).toEqual(["model"]);
		const original = [command("model")];
		expect(withModelCommand(original)).toBe(original);
	});
	it("matches a command name case-insensitively", () => {
		expect(isKnownCommand("help", held)).toBe(true);
		expect(isKnownCommand("HELP", held)).toBe(true);
	});
	it("matches an alias", () => {
		expect(isKnownCommand("title", held)).toBe(true);
	});
	it("refuses a word the catalogue does not name", () => {
		expect(isKnownCommand("language", held)).toBe(false);
	});
	it("treats everything as prose while the catalogue is empty", () => {
		expect(isKnownCommand("help", [])).toBe(false);
	});
	it("parses a draft only when the catalogue names its first word", () => {
		expect(parseKnownSlashDraft("/rename my session", held)).toEqual({
			command: "rename",
			args: "my session",
		});
		expect(parseKnownSlashDraft("/language", held)).toBeNull();
		expect(parseKnownSlashDraft("plain text", held)).toBeNull();
	});
});
