import { describe, expect, it, vi } from "vitest";

import {
	isAskNotificationItem,
	readSessionNotifications,
	SESSION_READ_BATCH_LIMIT,
	SESSION_READ_MAX_PAGES,
	SESSION_READ_PAGE_LIMIT,
	type SessionUnreadPage,
	type SessionUnreadPageRequest,
	writeNotificationReadBatches,
} from "./session-notifications-read";

const SID = "aaaaaaaaaaa1";
const OTHER_SID = "bbbbbbbbbbb2";

const item = (
	id: string,
	revision: number,
	overrides: Partial<{
		source: string;
		sessionId: string;
	}> = {},
) => ({
	id,
	revision,
	source: overrides.source ?? "notify",
	session: { id: overrides.sessionId ?? SID },
});

const page = (
	items: SessionUnreadPage["items"],
	overrides: Partial<SessionUnreadPage> = {},
): SessionUnreadPage => ({
	items,
	next_cursor: null,
	high_water: 100,
	...overrides,
});

describe("readSessionNotifications", () => {
	it("excludes rows created after the frozen through_seq across a real 105-row 2-page walk", async () => {
		const preBoundary = Array.from({ length: 105 }, (_, i) => ({
			...item(`n${i}`, 1),
			seq: i + 1,
		}));
		const postBoundary = Array.from({ length: 3 }, (_, i) => ({
			...item(`late${i}`, 1),
			seq: 200 + i,
		}));
		const rows = [...preBoundary, ...postBoundary];
		const seenRequests: SessionUnreadPageRequest[] = [];
		const readPage = async (req: SessionUnreadPageRequest) => {
			seenRequests.push(req);
			const through = req.through_seq ?? 105;
			const after = req.cursor ? Number(req.cursor) : 0;
			const matching = rows.filter((r) => r.seq <= through && r.seq > after);
			const slice = matching.slice(0, req.limit);
			const last = slice[slice.length - 1];
			return page(slice, {
				high_water: 105,
				next_cursor:
					matching.length > req.limit && last ? String(last.seq) : null,
			});
		};
		const written: string[] = [];
		const result = await readSessionNotifications(
			readPage,
			async (ids) => {
				written.push(...ids.map((i) => i.id));
				return {
					changed: ids.map((i) => i.id),
					unread_count: 3,
					high_water: 200,
				};
			},
			{ sessionId: SID },
		);
		expect(seenRequests).toHaveLength(2);
		expect(seenRequests[1]).toMatchObject({ through_seq: 105 });
		expect(written).toHaveLength(105);
		expect(written.some((id) => id.startsWith("late"))).toBe(false);
		expect(result).toMatchObject({
			observed: 105,
			changed: 105,
			failed: false,
		});
	});

	it("walks pages under the FIRST page's frozen through_seq (not a later page's high_water)", async () => {
		const readPage = vi.fn(async (req: SessionUnreadPageRequest) => {
			void req;
			return page([]);
		});
		readPage
			.mockResolvedValueOnce(
				page([item("n1", 5)], { high_water: 35, next_cursor: "c2" }),
			)
			.mockResolvedValueOnce(
				page([item("n2", 7)], { high_water: 36, next_cursor: null }),
			);

		const writes: Array<Array<{ id: string; revision: number }>> = [];
		const result = await readSessionNotifications(
			readPage,
			async (ids) => {
				writes.push([...ids]);
				return {
					changed: ids.map((t) => t.id),
					skipped: [],
					unread_count: 3,
					high_water: 37,
				};
			},
			{ sessionId: SID },
		);

		expect(readPage).toHaveBeenCalledTimes(2);
		expect(readPage.mock.calls[0]?.[0]).toEqual({
			state: "unread",
			session_id: SID,
			limit: SESSION_READ_PAGE_LIMIT,
		});
		// Second page MUST carry the first page's high_water (35), NOT page 2's 36.
		expect(readPage.mock.calls[1]?.[0]).toEqual({
			state: "unread",
			session_id: SID,
			limit: SESSION_READ_PAGE_LIMIT,
			through_seq: 35,
			cursor: "c2",
		});
		for (const req of readPage.mock.calls) {
			expect(req[0]).not.toHaveProperty("all");
		}
		expect(writes).toEqual([
			[
				{ id: "n1", revision: 5 },
				{ id: "n2", revision: 7 },
			],
		]);
		expect(result).toMatchObject({
			observed: 2,
			changed: 2,
			skipped: 0,
			failed: false,
			counts: { unread_count: 3, high_water: 37 },
		});
	});

	it("skips ask items (by `ask:` id OR `source: 'ask'`) and rows from other sessions", async () => {
		const writeRead = vi.fn(
			async (ids: Array<{ id: string; revision: number }>) => ({
				changed: ids.map((i) => i.id),
				unread_count: 0,
				high_water: 10,
			}),
		);
		const result = await readSessionNotifications(
			async () =>
				page([
					item("ask:aaaaaaaaaaa1:q1", 3),
					item("q2-composite", 4, { source: "ask" }),
					item("other-row", 2, { sessionId: OTHER_SID }),
					item("ok-row", 8),
					item("ask:bare", 1, { source: "notify" }),
				]),
			writeRead,
			{ sessionId: SID },
		);
		expect(writeRead).toHaveBeenCalledTimes(1);
		expect(writeRead.mock.calls[0]?.[0]).toEqual([
			{ id: "ok-row", revision: 8 },
		]);
		expect(result.observed).toBe(1);
		expect(isAskNotificationItem({ id: "ask:x:y", source: "notify" })).toBe(
			true,
		);
		expect(isAskNotificationItem({ id: "n1", source: "ask" })).toBe(true);
		expect(isAskNotificationItem({ id: "n1", source: "notify" })).toBe(false);
	});

	it("uses `page.observed` revision over item.revision when stated, and dedupes ids across pages", async () => {
		const writeRead = vi.fn(
			async (ids: Array<{ id: string; revision: number }>) => ({
				changed: ids.map((i) => i.id),
				unread_count: 0,
				high_water: 20,
			}),
		);
		await readSessionNotifications(
			(async (req: SessionUnreadPageRequest) =>
				req.cursor === undefined
					? page([item("n1", 10)], {
							high_water: 50,
							next_cursor: "p2",
							observed: [{ id: "n1", revision: 14 }],
						})
					: page([item("n1", 10), item("n2", 6)], {
							high_water: 50,
							next_cursor: null,
							observed: [{ id: "n2", revision: 6 }],
						})) as never,
			writeRead,
			{ sessionId: SID },
		);
		expect(writeRead.mock.calls[0]?.[0]).toEqual([
			{ id: "n1", revision: 14 },
			{ id: "n2", revision: 6 },
		]);
	});

	it("issues no write when there are no non-ask unread items (even when asks are present)", async () => {
		const writeRead = vi.fn();
		const result = await readSessionNotifications(
			async () =>
				page([item("ask:s:a", 1), item("ask-other", 1, { source: "ask" })]),
			writeRead,
			{ sessionId: SID },
		);
		expect(writeRead).not.toHaveBeenCalled();
		expect(result).toEqual({
			observed: 0,
			changed: 0,
			skipped: 0,
			failed: false,
		});
	});

	it("stops on a non-advancing cursor instead of looping forever", async () => {
		let calls = 0;
		const result = await readSessionNotifications(
			async () => {
				calls += 1;
				return page([item(`n${calls}`, calls)], {
					next_cursor: "stuck-cursor",
					high_water: 10,
				});
			},
			async (ids) => ({
				changed: ids.map((i) => i.id),
				unread_count: 0,
				high_water: 10,
			}),
			{ sessionId: SID },
		);
		// Page 1 sets cursor "stuck-cursor"; page 2 returns the SAME cursor -> stop.
		expect(calls).toBe(2);
		expect(result.failed).toBe(false);
		expect(result.observed).toBe(2);
	});

	it("caps the walk at SESSION_READ_MAX_PAGES (<= 500 tokens, one write batch)", async () => {
		let calls = 0;
		const writeRead = vi.fn(
			async (ids: Array<{ id: string; revision: number }>) => ({
				changed: ids.map((i) => i.id),
				unread_count: 10_000,
				high_water: 500,
			}),
		);
		const result = await readSessionNotifications(
			async (req) => {
				calls += 1;
				const start = (req.cursor ? Number(req.cursor) : 0) + 1;
				const rows = Array.from({ length: 100 }, (_, i) =>
					item(`n${start + i}`, 1),
				);
				return page(rows, {
					high_water: 10_000,
					next_cursor: String(start + 99),
				});
			},
			writeRead,
			{ sessionId: SID },
		);
		expect(calls).toBe(SESSION_READ_MAX_PAGES);
		expect(SESSION_READ_MAX_PAGES * SESSION_READ_PAGE_LIMIT).toBe(
			SESSION_READ_BATCH_LIMIT,
		);
		expect(writeRead).toHaveBeenCalledTimes(1);
		expect(writeRead.mock.calls[0]?.[0]).toHaveLength(500);
		expect(result).toMatchObject({
			observed: 500,
			changed: 500,
			failed: false,
		});
	});

	it("returns failed:true without throwing when page read rejects (and never writes)", async () => {
		const writeRead = vi.fn();
		const result = await readSessionNotifications(
			async () => {
				throw new Error("503 relay unavailable");
			},
			writeRead,
			{ sessionId: SID },
		);
		expect(result).toEqual({
			observed: 0,
			changed: 0,
			skipped: 0,
			failed: true,
		});
		expect(writeRead).not.toHaveBeenCalled();
	});

	it("returns failed:true without throwing when patchNotifications rejects", async () => {
		const result = await readSessionNotifications(
			async () => page([item("n1", 4)]),
			async () => {
				throw new Error("401 refused");
			},
			{ sessionId: SID },
		);
		expect(result).toEqual({
			observed: 1,
			changed: 0,
			skipped: 0,
			failed: true,
		});
	});

	it("reports server-skipped tokens separately from transport failure", async () => {
		const result = await readSessionNotifications(
			async () => page([item("n1", 4), item("n2", 5)]),
			async () => ({
				changed: ["n2"],
				skipped: [{ id: "n1", reason: "stale_revision" }],
				unread_count: 1,
				high_water: 12,
			}),
			{ sessionId: SID },
		);
		expect(result).toMatchObject({
			observed: 2,
			changed: 1,
			skipped: 1,
			failed: false,
		});
	});
});

describe("writeNotificationReadBatches", () => {
	it("chunks >500 tokens into 500-sized op batches", async () => {
		const tokens = Array.from({ length: 1_200 }, (_, i) => ({
			id: `n${i}`,
			revision: i + 1,
		}));
		const sizes: number[] = [];
		const result = await writeNotificationReadBatches(async (batch) => {
			sizes.push(batch.length);
			expect(batch.every((t) => Number.isInteger(t.revision))).toBe(true);
			return {
				changed: batch.map((t) => t.id),
				unread_count: 1_200 - batch.length,
				high_water: 1_200,
			};
		}, tokens);
		expect(sizes).toEqual([500, 500, 200]);
		expect(result).toMatchObject({ changed: 1_200, skipped: 0, failed: false });
	});

	it("stops on a throwing batch, keeping earlier confirmed counts and latest badge block", async () => {
		const tokens = Array.from({ length: 700 }, (_, i) => ({
			id: `n${i}`,
			revision: 1,
		}));
		const result = await writeNotificationReadBatches(async (batch) => {
			if (batch.length === 200) throw new Error("network drop");
			return {
				changed: batch.map((t) => t.id),
				unread_count: 200,
				high_water: 50,
			};
		}, tokens);
		expect(result).toMatchObject({
			changed: 500,
			failed: true,
			counts: { unread_count: 200, high_water: 50 },
		});
	});
});
