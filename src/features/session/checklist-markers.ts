export type ChecklistMarker = {
	message_id: string;
	index: number;
	source: string;
	initial: boolean;
};
export type ChecklistChange = Omit<ChecklistMarker, "initial"> & {
	checked: boolean;
	expected_revision: number;
};
export type ChecklistState = {
	revision: number;
	items: Record<
		string,
		Record<
			string,
			{ source: string; checked: boolean | null; revision: number }
		>
	>;
};

// Wire contract: local_operator/session/checklist.py. Count physical marker
// lines across the whole answer, including examples. Only return actionable
// lines to the list renderer; the owner independently checks CommonMark.
const newline = /\r\n?|\n/;
const trimPadding = /^[ \t]+|[ \t]+$/g;
const marker = /^[ \t]*(?:[-*+]|[0-9]{1,9}[.)])[ \t]+\[([ xX])\](?:[ \t]+|$)/;
const indent = /^[ \t]*/;
const fence = /^(`{3,}|~{3,})(.*)$/;
const list = /^([-*+]|[0-9]{1,9}[.)])([ \t]+|$)/;
function columns(padding: string, column = 0) {
	for (const ch of padding) column += ch === "\t" ? 4 - (column % 4) : 1;
	return column;
}

// The phone's lightweight Markdown renderer flattens lists. Track their
// content columns, not just the preceding line: continuations and blank
// lines retain the parent, and code is indented four columns *within* it.
function listContext() {
	const parents: number[] = [];
	let open = "";
	return (raw: string) => {
		const padding = indent.exec(raw)?.[0] ?? "";
		const column = columns(padding);
		const body = raw.slice(padding.length);
		if (!body) return false;
		while (column < (parents.at(-1) ?? 0)) {
			parents.pop();
			open = ""; // A fence cannot outlive its list item.
		}
		if (column - (parents.at(-1) ?? 0) >= 4) return false;
		if (open) {
			const delimiter = fence.exec(body);
			if (delimiter?.[1]?.startsWith(open) && !delimiter[2]?.trim()) open = "";
			return false;
		}
		const prefix = list.exec(body);
		if (prefix) {
			const after = column + (prefix[1]?.length ?? 0);
			const width = columns(prefix[2] ?? "", after) - after;
			// More than four spaces after a bullet start indented code.
			parents.push(after + (width > 0 && width <= 4 ? width : 1));
			if (width > 4) return false;
		}
		const delimiter = fence.exec(body.slice(prefix?.[0].length ?? 0));
		if (
			delimiter &&
			!(delimiter[1]?.startsWith("`") && delimiter[2]?.includes("`"))
		) {
			open = delimiter[1] ?? "";
		}
		return !!prefix;
	};
}

export function checklistMarkers(message_id: string, text: string) {
	const tasks = new Map<number, ChecklistMarker>();
	if (!text.includes("[")) return tasks;
	let stamp = 2166136261;
	let index = 0;
	const inList = listContext();
	for (const [line, raw] of text.split(newline).entries()) {
		const eligible = inList(raw);
		const match = marker.exec(raw);
		if (!match) continue;
		if (eligible) {
			tasks.set(line, {
				message_id,
				index,
				initial: match[1] !== " ",
				source: "",
			});
		}
		index++;
		// FNV-1a on UTF-16LE bytes. No labels are persisted or sent back.
		const value = `${raw.replace(trimPadding, "")}\n`;
		for (let i = 0; i < value.length; i++) {
			const code = value.charCodeAt(i);
			stamp = Math.imul(stamp ^ (code & 255), 16777619);
			stamp = Math.imul(stamp ^ (code >>> 8), 16777619);
		}
	}
	const source = (stamp >>> 0).toString(16).padStart(8, "0");
	for (const task of tasks.values()) task.source = source;
	return tasks;
}
