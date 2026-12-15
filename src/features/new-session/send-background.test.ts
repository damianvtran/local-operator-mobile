import { beforeEach, describe, expect, it, vi } from "vitest";
import { beginSendBackgroundTask as beginFallback } from "./send-background";
import { beginSendBackgroundTask } from "./send-background.ios";

const { lookup, begin, end } = vi.hoisted(() => ({
	lookup: vi.fn(),
	begin: vi.fn<() => string | null>(),
	end: vi.fn<(token: string) => void>(),
}));
vi.mock("expo", () => ({ requireOptionalNativeModule: lookup }));

beforeEach(() => {
	vi.resetAllMocks();
	lookup.mockReturnValue({ begin, end });
});

describe("send execution grace", () => {
	it("acquires synchronously and releases each overlapping send only once", () => {
		begin.mockReturnValueOnce("first").mockReturnValueOnce("second");
		const first = beginSendBackgroundTask();
		expect(lookup).toHaveBeenCalledWith("LopSendBackground");
		expect(begin).toHaveBeenCalledTimes(1);
		const second = beginSendBackgroundTask();
		expect(end).not.toHaveBeenCalled();
		second();
		second();
		first();
		expect(end.mock.calls).toEqual([["second"], ["first"]]);
	});

	it("does not consult native modules on web or Android", () => {
		beginFallback()();
		expect(lookup).not.toHaveBeenCalled();
	});

	it("tolerates Expo Go, a denied assertion, or a failed bridge", () => {
		lookup.mockReturnValueOnce(null);
		begin.mockReturnValueOnce(null).mockImplementationOnce(() => {
			throw Error("Unavailable");
		});
		beginSendBackgroundTask()();
		beginSendBackgroundTask()();
		beginSendBackgroundTask()();
		expect(begin).toHaveBeenCalledTimes(2);
		expect(end).not.toHaveBeenCalled();
	});

	it("never turns cleanup into a send failure, even if the module shut down", () => {
		begin.mockReturnValueOnce("token");
		end.mockImplementationOnce(() => {
			throw Error("Destroyed");
		});
		const release = beginSendBackgroundTask();
		release();
		release();
		expect(end).toHaveBeenCalledExactlyOnceWith("token");
	});
});
