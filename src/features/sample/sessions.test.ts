import { describe, expect, it } from "vitest";
import {
	pendingRequestSchema,
	subagentRowSchema,
	transcriptEntrySchema,
} from "@/contracts";
import { pendingView } from "@/features/session/pending";
import { projectSubagents, projectTodos } from "@/features/session/projection";
import { editDraft } from "@/features/team-bridge/mentions/mention-state";
import { t } from "@/i18n";
import { conversationSchema, messageSchema } from "@/team-bridge/contract";
import { replyThreadSummary } from "@/team-bridge/reply-threads";
import { blankDraft, post, react, sampleRooms } from "./bridge";
import {
	blankSession,
	decide,
	finish,
	matchingSessions,
	models,
	type RunSettings,
	sampleSessions,
	send,
} from "./sessions";

const settings: RunSettings = { model: models[0], effort: "medium" };
const at = new Date("2026-04-03T12:00:00Z");

describe("offline sample", () => {
	it("builds new display contracts on each entry, with an actual ask, approval, agents, tasks and past conversation", () => {
		const sessions = sampleSessions(settings);
		for (const session of sessions) {
			for (const entry of session.entries) transcriptEntrySchema.parse(entry);
			for (const agent of session.agents) subagentRowSchema.parse(agent);
			if (session.pending) pendingRequestSchema.parse(session.pending);
		}
		const [guide, print, map, past] = sessions;
		if (!guide || !print?.pending || !map?.pending || !past)
			throw new Error("missing display data");
		expect(guide.response).toBeTruthy();
		expect(projectSubagents(guide.agents).rows).toHaveLength(2);
		expect(projectTodos(guide.todos)).toMatchObject({ done: 2, total: 3 });
		expect(past.ended).toBe(true);
		expect(matchingSessions(sessions, "BINOCULARS")).toEqual([past]);
		expect(
			pendingView({
				pending: print.pending,
				pendingCount: 1,
				computerLabel: "sample",
				cwd: "",
				ended: false,
				sessionKind: "mobile",
			}),
		).toMatchObject({ runsOnComputer: false, terminalOnly: false });
		for (const [choice, receipt] of [
			[true, t("mobile.sample.approved")],
			[false, t("mobile.sample.denied")],
		] as const) {
			const done = decide(print, choice);
			expect(done.pending).toBeNull();
			expect(done.entries.at(-1)?.text).toBe(receipt);
			expect(decide(done, !choice)).toBe(done);
		}
		expect(decide(print, "yes")).toBe(print);
		expect(decide(map, true)).toBe(map);
		expect(decide(map, "unknown")).toBe(map);
		expect(decide(map, t("mobile.sample.north")).entries.at(-1)?.text).toBe(
			t("mobile.sample.answer", { choice: t("mobile.sample.north") }),
		);
		expect(sampleSessions(settings)[0]?.entries).not.toBe(guide.entries);
	});
	it("does not execute, interpret or turn typed input into assistant markdown, even during an interrupted turn", () => {
		const session = blankSession("local", settings);
		expect(send(session)).toBe(session);
		const draft = "  [link](https://example.invalid/)  ";
		const first = send({ ...session, draft });
		expect(first.entries[0]).toMatchObject({ kind: "user", text: draft });
		expect(first.draft).toBe("");
		const stopped = finish(first, first.entries.length, true);
		expect(stopped.entries.at(-1)?.text).toBe(t("mobile.sample.stopped"));
		const next = send({ ...stopped, draft });
		expect(finish(next, first.entries.length)).toBe(next);
		expect(finish(next, next.entries.length).entries.at(-1)).toMatchObject({
			kind: "assistant",
			text: t("mobile.sample.reply"),
		});
	});
	it("keeps channel, reply and DM data disjoint; mutations cannot change the next run", () => {
		const rooms = sampleRooms(at, "sample-club");
		for (const room of rooms) {
			conversationSchema.parse(room.conversation);
			for (const m of room.messages) messageSchema.parse(m);
		}
		const [channel, dm] = rooms;
		const root = channel?.messages[0];
		if (!channel || !dm || !root) throw new Error("missing room");
		expect(post(channel, undefined, at.toISOString())).toBe(channel);
		const draft = editDraft(blankDraft(), "Local note");
		const sent = post(
			{ ...channel, drafts: { [root.id]: draft, main: draft } },
			root.id,
			at.toISOString(),
		);
		expect(sent.drafts.main).toEqual(draft);
		expect(sent.drafts[root.id]?.text).toBe("");
		expect(sent.messages.at(-1)).toMatchObject({
			body: t("mobile.sample.chat_reply"),
			thread_root_id: root.id,
		});
		expect(sent.messages.at(-2)?.body).toBe("Local note");
		expect(replyThreadSummary(sent.messages[0] ?? {})).toMatchObject({
			count: 3,
		});
		const reacted = react(sent, root.id, "👍");
		expect(reacted.messages[0]?.reactions?.[0]?.count).toBe(2);
		expect(react(reacted, root.id, "👍")).toEqual(sent);
		expect(sampleRooms(at, "sample-club")).toEqual(rooms);
		expect(dm.messages).toHaveLength(1);
	});
});
