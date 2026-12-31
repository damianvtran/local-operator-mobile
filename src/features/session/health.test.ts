/**
 * The precedence ladder, as a table: every branch and every tie, in one place.
 * The web client's own table (`session-health.state.test.ts`, #3008) is the
 * same shape, so a disagreement between the two clients is a diff, not a hunt.
 */
import { describe, expect, it } from "vitest";

import {
	type HealthInput,
	headerHealth,
	healthAnnouncement,
	healthDetailKey,
	healthIsEnded,
	healthLabel,
	healthLink,
	type LinkInput,
	sessionHealth,
} from "@/features/session/health";
import { healthCopy } from "@/features/session/health-copy";

type Row = {
	name: string;
	projection: HealthInput | null;
	connected: boolean;
	health: ReturnType<typeof sessionHealth>;
};

const ROWS: Row[] = [
	/* --- the five plain states --- */
	{
		name: "live: a running owner, fresh heartbeat, link up",
		projection: {
			ended: false,
			degraded: false,
			pid: 4242,
			heartbeat_stale: false,
		},
		connected: true,
		health: "live",
	},
	{
		name: "reconnecting: the phone's own link is down",
		projection: {
			ended: false,
			degraded: false,
			pid: 4242,
			heartbeat_stale: false,
		},
		connected: false,
		health: "reconnecting",
	},
	{
		name: "not answering: degraded (the relay cannot reach the owner)",
		projection: {
			ended: false,
			degraded: true,
			pid: 4242,
			heartbeat_stale: false,
		},
		connected: true,
		health: "not_answering",
	},
	{
		name: "not answering: heartbeat_stale (the owner has gone quiet)",
		projection: {
			ended: false,
			degraded: false,
			pid: 4242,
			heartbeat_stale: true,
		},
		connected: true,
		health: "not_answering",
	},
	{
		name: "ended: the relay watched the process die",
		projection: { ended: true, degraded: false, pid: 0, heartbeat_stale: null },
		connected: true,
		health: "ended",
	},
	{
		name: "ended: pid 0, a disk rebuild with no running owner",
		projection: {
			ended: false,
			degraded: false,
			pid: 0,
			heartbeat_stale: null,
		},
		connected: true,
		health: "ended",
	},

	/* --- the precedence ties, in ladder order --- */
	{
		name: "ended beats reconnecting: a receipt outranks a stale frame",
		projection: { ended: true, degraded: true, pid: 0, heartbeat_stale: true },
		connected: false,
		health: "ended",
	},
	{
		name: "reconnecting beats degraded: the last frame cannot be confirmed",
		projection: {
			ended: false,
			degraded: true,
			pid: 4242,
			heartbeat_stale: false,
		},
		connected: false,
		health: "reconnecting",
	},
	{
		name: "reconnecting beats heartbeat_stale",
		projection: {
			ended: false,
			degraded: false,
			pid: 4242,
			heartbeat_stale: true,
		},
		connected: false,
		health: "reconnecting",
	},
	{
		name: "reconnecting beats pid 0: a disk rebuild over a dropped link",
		projection: {
			ended: false,
			degraded: false,
			pid: 0,
			heartbeat_stale: null,
		},
		connected: false,
		health: "reconnecting",
	},
	{
		name: "degraded beats pid 0: a live entry served as a disk rebuild",
		projection: {
			ended: false,
			degraded: true,
			pid: 0,
			heartbeat_stale: false,
		},
		connected: true,
		health: "not_answering",
	},
	{
		name: "heartbeat_stale beats pid 0",
		projection: {
			ended: false,
			degraded: false,
			pid: 0,
			heartbeat_stale: true,
		},
		connected: true,
		health: "not_answering",
	},

	/* --- absence is not a signal --- */
	{
		name: "heartbeat_stale undefined (older daemon) is no yellow",
		projection: { ended: false, degraded: false, pid: 4242 },
		connected: true,
		health: "live",
	},
	{
		name: "heartbeat_stale null (not reported) is no yellow",
		projection: {
			ended: false,
			degraded: false,
			pid: 4242,
			heartbeat_stale: null,
		},
		connected: true,
		health: "live",
	},
	{
		name: "heartbeat_stale false is no yellow",
		projection: {
			ended: false,
			degraded: false,
			pid: 4242,
			heartbeat_stale: false,
		},
		connected: true,
		health: "live",
	},
	{
		name: "no projection at all is live, not ended: absence is not pid 0",
		projection: null,
		connected: true,
		health: "live",
	},
	{
		name: "the pure rule with no projection and no link reads reconnecting (the header never asks: headerHealth draws no dot before the first frame)",
		projection: null,
		connected: false,
		health: "reconnecting",
	},
	{
		name: "pid absent (not reported) is not pid 0",
		projection: { ended: false, degraded: false },
		connected: true,
		health: "live",
	},
	{
		name: "a streaming turn is not an input: busy is green",
		projection: {
			ended: false,
			degraded: false,
			pid: 4242,
			heartbeat_stale: false,
		},
		connected: true,
		health: "live",
	},
];

describe("sessionHealth", () => {
	it.each(ROWS)("$name", ({ projection, connected, health }) => {
		expect(sessionHealth(projection, connected)).toBe(health);
	});
});

describe("sessionHealth — the remaining tie", () => {
	it("ended beats both yellow causes with the link up", () => {
		expect(
			sessionHealth(
				{ ended: true, degraded: true, heartbeat_stale: true, pid: 4242 },
				true,
			),
		).toBe("ended");
	});
});

/* The header's reading: `null` is "draw no dot, announce nothing". */
describe("headerHealth", () => {
	const live = { ended: false, degraded: false, pid: 4242 };
	it.each([
		{
			name: "no frame yet, link down: no reading (not reconnecting)",
			projection: null,
			link: "retrying",
			want: null,
		},
		{
			name: "no frame yet, link up: no reading (not live)",
			projection: null,
			link: "up",
			want: null,
		},
		{
			name: "first frame, link up: the rule",
			projection: live,
			link: "up",
			want: "live",
		},
		{
			name: "a frame then a drop: reconnecting",
			projection: live,
			link: "retrying",
			want: "reconnecting",
		},
		{
			name: "a frame then a stop: no reading, the banner owns it",
			projection: live,
			link: "stopped",
			want: null,
		},
		{
			name: "ended survives a stop: it is a receipt",
			projection: { ...live, ended: true },
			link: "stopped",
			want: "ended",
		},
		{
			name: "pid 0 does not survive a stop: it is a reading",
			projection: { ...live, pid: 0 },
			link: "stopped",
			want: null,
		},
		{
			name: "null heartbeat_stale is no signal",
			projection: { ...live, heartbeat_stale: null },
			link: "up",
			want: "live",
		},
	] as const)("$name", ({ projection, link, want }) => {
		expect(headerHealth(projection, link)).toBe(want);
	});
});

describe("healthLink", () => {
	const up: LinkInput = {
		entryConnected: true,
		droppedSinceFrame: false,
		reopenOverdue: false,
		online: null,
		stoppedOnError: false,
		streamClosed: false,
		routeRefused: false,
	};
	it.each([
		{ name: "an open stream with no drop is up", input: up, want: "up" },
		{
			name: "unknown network is not offline",
			input: { ...up, online: null },
			want: "up",
		},
		{
			name: "any transport drop since the last frame is retrying",
			input: { ...up, droppedSinceFrame: true },
			want: "retrying",
		},
		{
			name: "a reopen past its deadline is retrying",
			input: { ...up, reopenOverdue: true },
			want: "retrying",
		},
		{
			name: "the platform's offline is retrying",
			input: { ...up, online: false },
			want: "retrying",
		},
		{
			name: "a stream the store closed is retrying",
			input: { ...up, entryConnected: false },
			want: "retrying",
		},
		{
			name: "a stop beats every retry signal",
			input: {
				...up,
				entryConnected: false,
				droppedSinceFrame: true,
				stoppedOnError: true,
			},
			want: "stopped",
		},
		{
			/* QA round 3, Q10: a 401 on the session's OWN stream ended every retry
			 * and the dot still said "Reconnecting — keeps trying", because only the
			 * provider's `lastError` was read. The loop's terminal state is the fact,
			 * so it is read on its own — with no error anywhere. */
			name: "the stream's own closed state is a stop even with no error recorded",
			input: { ...up, streamClosed: true },
			want: "stopped",
		},
		{
			/* Review round 4, N1: the shape QA and UX actually measured — the route
			 * client refuses while the stream's own terminal report is dropped by
			 * the effect's teardown, so `streamClosed` never becomes true. */
			name: "a refused route is a stop even when the stream never reports closed",
			input: {
				...up,
				entryConnected: false,
				streamClosed: false,
				routeRefused: true,
			},
			want: "stopped",
		},
		{
			name: "the stream's closed state also beats a drop and a closed store",
			input: {
				...up,
				entryConnected: false,
				droppedSinceFrame: true,
				streamClosed: true,
			},
			want: "stopped",
		},
	] as const)("$name", ({ input, want }) => {
		expect(healthLink(input)).toBe(want);
	});
});

describe("what a live region announces", () => {
	/* REVIEW ROUND 4, N2 / UX U11. Every row is a render sequence a reader
	 *  produces: opening straight into a state, the age ticker re-rendering with
	 *  the same reading, the first frame landing on a bare header, and real
	 *  changes. The previous version filled the region on the second row. */
	it.each([
		{ before: null, next: "ended", want: "" },
		{ before: "ended", next: "ended", want: "" },
		{ before: null, next: "live", want: "" },
		{ before: "live", next: "reconnecting", want: "Reconnecting" },
		{ before: "reconnecting", next: "ended", want: "Ended" },
		{ before: "ended", next: "not_answering", want: "Not answering" },
		{ before: "ended", next: "live", want: "" },
		{ before: "reconnecting", next: null, want: "" },
		{ before: null, next: null, want: "" },
	] as const)(
		"$before -> $next announces '$want'",
		({ before, next, want }) => {
			expect(healthAnnouncement(before, next)).toBe(want);
		},
	);
});

it("Cloud setup/rebound has no Ended announcement or local Resume sheet", () => {
	expect(headerHealth({ pid: 0 }, "up")).toBe("ended");
	expect(headerHealth({ pid: 0 }, "up", true)).toBeNull();
	expect(headerHealth({ pid: 0, ended: true }, "retrying", true)).toBeNull();
	expect(headerHealth({ pid: 77 }, "up", true)).toBe("live");
});
describe("healthDetailKey", () => {
	it("says 'dropped' when degraded, even with a stale heartbeat too", () => {
		const projection = { degraded: true, heartbeat_stale: true, pid: 0 };
		expect(sessionHealth(projection, true)).toBe("not_answering");
		expect(healthDetailKey("not_answering", projection)).toBe(
			"relay.health.dropped_detail",
		);
	});

	it("says 'quiet' when only the heartbeat is stale", () => {
		const projection = { degraded: false, heartbeat_stale: true, pid: 4242 };
		expect(healthDetailKey("not_answering", projection)).toBe(
			"relay.health.quiet_detail",
		);
	});

	it("maps the other three states to their own sentence", () => {
		expect(healthDetailKey("live", null)).toBe("relay.health.live_detail");
		expect(healthDetailKey("reconnecting", null)).toBe(
			"relay.health.reconnecting_detail",
		);
		expect(healthDetailKey("ended", null)).toBe("relay.health.ended_detail");
	});
});

describe("the words", () => {
	it("every state has a label, so colour is never the only signal", () => {
		for (const health of [
			"live",
			"not_answering",
			"reconnecting",
			"ended",
		] as const) {
			expect(healthLabel(health).length).toBeGreaterThan(0);
		}
	});

	it("the labels and the composer's ended sentences are the web client's verbatim strings", () => {
		expect(healthLabel("live")).toBe("Live");
		expect(healthLabel("not_answering")).toBe("Not answering");
		expect(healthLabel("reconnecting")).toBe("Reconnecting");
		expect(healthLabel("ended")).toBe("Ended");
		expect(healthCopy()["relay.health.ended_send_failed"]).toContain(
			"couldn't be reopened",
		);
	});
});

describe("healthIsEnded", () => {
	it("is true only for the grey verdict, so the composer reads the dot not projection.ended", () => {
		expect(healthIsEnded("ended")).toBe(true);
		expect(healthIsEnded("live")).toBe(false);
		expect(healthIsEnded("not_answering")).toBe(false);
		expect(healthIsEnded("reconnecting")).toBe(false);
	});
});
