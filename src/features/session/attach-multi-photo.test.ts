import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PromptImage } from "@/contracts";
import { t } from "@/i18n";

/*
 * Multi-photo library attach at the real module boundary: `attach.ts` with
 * `expo-image-picker` / `expo-file-system` faked the way `attach-camera.test.ts`
 * does (option shapes and the `assets` array read from expo-image-picker 57.0.20).
 * Asserted: the options the system picker is opened with, what lands in the draft
 * and in what order, which cache copies are removed, and what the reader is told.
 */

const native = vi.hoisted(() => ({
	os: "ios" as "ios" | "android" | "web",
	cacheUri:
		"file:///var/mobile/Containers/Data/Application/0000/Library/Caches/",
	libraryCalls: [] as unknown[],
	cameraCalls: [] as unknown[],
	launchResult: null as unknown,
	deleted: [] as string[],
}));

vi.mock("react-native", () => ({
	Platform: {
		get OS() {
			return native.os;
		},
	},
}));

vi.mock("expo-image-picker", () => ({
	launchCameraAsync: async (options: unknown) => {
		native.cameraCalls.push(options);
		return native.launchResult;
	},
	launchImageLibraryAsync: async (options: unknown) => {
		native.libraryCalls.push(options);
		return native.launchResult;
	},
}));

vi.mock("expo-file-system", () => {
	class File {
		constructor(readonly uri: string) {}
		info() {
			return { exists: !native.deleted.includes(this.uri) };
		}
		delete() {
			native.deleted.push(this.uri);
		}
	}
	return {
		File,
		Paths: {
			get cache() {
				return { uri: native.cacheUri };
			},
		},
	};
});

import {
	fitPhotos,
	MAX_LIBRARY_PHOTOS,
	PHOTO_BASE64_BUDGET_CHARS,
	readImagesFrom,
	takePhotoWithCamera,
} from "./attach";

const uri = (n: number) => `${native.cacheUri}ImagePicker/${n}.jpg`;
/** A JPEG-looking base64 payload of exactly `chars` characters, distinct by `n`. */
const payload = (n: number, chars = 40) =>
	`/9j/${String(n).padStart(4, "0")}`.padEnd(chars, "A");
const asset = (n: number, chars?: number) => ({
	uri: uri(n),
	base64: payload(n, chars),
	mimeType: "image/jpeg",
});
const photo = (n: number, chars?: number): PromptImage => ({
	data_b64: payload(n, chars),
	mime_type: "image/jpeg",
});
const picked = (...assets: unknown[]) => {
	native.launchResult = { canceled: false, assets };
};
const draftOf = (count: number, chars?: number): PromptImage[] =>
	Array.from({ length: count }, (_, n) => photo(100 + n, chars));

beforeEach(() => {
	native.os = "ios";
	native.libraryCalls = [];
	native.cameraCalls = [];
	native.launchResult = null;
	native.deleted = [];
});

describe("the library opens as a multi-select picker", () => {
	it("asks for the photos the draft still has room for, in one open", async () => {
		picked(asset(1));
		await readImagesFrom("library", () => []);
		expect(native.libraryCalls).toEqual([
			{
				mediaTypes: ["images"],
				base64: true,
				allowsMultipleSelection: true,
				selectionLimit: MAX_LIBRARY_PHOTOS,
				orderedSelection: true,
			},
		]);
	});

	it("subtracts the photos already in the draft from the limit", async () => {
		picked(asset(1));
		await readImagesFrom("library", () => draftOf(7));
		expect(native.libraryCalls[0]).toMatchObject({
			allowsMultipleSelection: true,
			selectionLimit: 3,
		});
	});

	it("asks for a single pick when one slot is left (Android treats a limit of 1 as single)", async () => {
		picked(asset(1));
		await readImagesFrom("library", () => draftOf(MAX_LIBRARY_PHOTOS - 1));
		expect(native.libraryCalls[0]).toMatchObject({
			allowsMultipleSelection: false,
			selectionLimit: 1,
		});
	});

	it("leaves the camera a single capture, unchanged", async () => {
		native.launchResult = { canceled: false, assets: [asset(1)] };
		await takePhotoWithCamera();
		expect(native.cameraCalls).toEqual([
			{ mediaTypes: ["images"], base64: true, allowsEditing: false },
		]);
	});
});

describe("what a multi-photo pick adds", () => {
	it("N assets become N images in picker order, each cache copy removed", async () => {
		picked(asset(1), asset(2), asset(3));
		const read = await readImagesFrom("library", () => []);
		expect(read.images.map((image) => image.data_b64)).toEqual([
			payload(1),
			payload(2),
			payload(3),
		]);
		expect(read.notice).toBeNull();
		expect(native.deleted).toEqual([uri(1), uri(2), uri(3)]);
	});

	it("keeps the first photos and says so when the picker returns more than the draft can take", async () => {
		const room = 3;
		const assets = [1, 2, 3, 4].map((n) => asset(n));
		picked(...assets);
		const read = await readImagesFrom("library", () =>
			draftOf(MAX_LIBRARY_PHOTOS - room),
		);
		expect(read.images.map((image) => image.data_b64)).toEqual([
			payload(1),
			payload(2),
			payload(3),
		]);
		expect(read.notice).toBe(
			t("mobile.session.composer.photos_trimmed", {
				kept: 3,
				picked: 4,
				max: MAX_LIBRARY_PHOTOS,
			}),
		);
		expect(read.notice).toBe(
			"Added 3 of 4 photos. A message holds up to 10; send these, then add the rest.",
		);
		// The dropped photo's copy goes too: nothing is left in the cache.
		expect(native.deleted).toEqual([uri(1), uri(2), uri(3), uri(4)]);
	});

	it("measures the draft AFTER the picker closes, not before", async () => {
		picked(asset(1), asset(2));
		let draft = draftOf(0);
		const reading = readImagesFrom("library", () => draft);
		// A photo landed in the draft while the picker was open.
		draft = draftOf(MAX_LIBRARY_PHOTOS - 1);
		const read = await reading;
		expect(read.images.map((image) => image.data_b64)).toEqual([payload(1)]);
		expect(read.notice).toContain("Added 1 of 2 photos");
	});

	it("trims to the byte budget and says it was size, not count", async () => {
		const big = Math.floor(PHOTO_BASE64_BUDGET_CHARS / 2) - 10;
		picked(asset(1, big), asset(2, big), asset(3, big));
		const read = await readImagesFrom("library", () => []);
		expect(read.images.map((image) => image.data_b64.length)).toEqual([
			big,
			big,
		]);
		expect(read.notice).toBe(
			t("mobile.session.composer.photos_trimmed_size", {
				kept: 2,
				picked: 3,
			}),
		);
		expect(native.deleted).toHaveLength(3);
	});

	it("always keeps the first photo of an empty draft, even over the budget", async () => {
		picked(asset(1, PHOTO_BASE64_BUDGET_CHARS + 1000), asset(2));
		const read = await readImagesFrom("library", () => []);
		expect(read.images.map((image) => image.data_b64.slice(0, 8))).toEqual([
			payload(1).slice(0, 8),
		]);
		expect(read.notice).toContain("Added 1 of 2 photos");
	});

	it("does not open the picker when the draft already has the most photos", async () => {
		const read = await readImagesFrom("library", () =>
			draftOf(MAX_LIBRARY_PHOTOS),
		);
		expect(native.libraryCalls).toEqual([]);
		expect(read).toEqual({
			images: [],
			notice: t("mobile.session.composer.photos_full", {
				max: MAX_LIBRARY_PHOTOS,
			}),
		});
		expect(read.notice).toBe(
			"This message already has 10 photos. Send it first, then add more.",
		);
	});

	it("does not open the picker when the photos in the draft use up the size budget", async () => {
		const read = await readImagesFrom("library", () => [
			photo(1, PHOTO_BASE64_BUDGET_CHARS),
		]);
		expect(native.libraryCalls).toEqual([]);
		expect(read.notice).toBe(t("mobile.session.composer.photos_full_size"));
	});

	it("says the draft is full, not 'added 0 of N', when nothing picked fits", async () => {
		picked(asset(1, 5000));
		const read = await readImagesFrom("library", () => [
			photo(9, PHOTO_BASE64_BUDGET_CHARS - 100),
		]);
		expect(read.images).toEqual([]);
		expect(read.notice).toBe(t("mobile.session.composer.photos_full_size"));
		expect(native.deleted).toEqual([uri(1)]);
	});

	it("adds nothing and says nothing when the reader backs out", async () => {
		native.launchResult = { canceled: true, assets: null };
		expect(await readImagesFrom("library", () => draftOf(2))).toEqual({
			images: [],
			notice: null,
		});
		expect(native.deleted).toEqual([]);
	});

	it("fails the whole pick when one photo has no bytes, and still removes every copy", async () => {
		picked(asset(1), { ...asset(2), base64: null }, asset(3));
		await expect(readImagesFrom("library", () => [])).rejects.toThrow(
			"could not be read",
		);
		expect(native.deleted).toEqual([uri(1), uri(2), uri(3)]);
	});
});

describe("fitPhotos", () => {
	const limits = { maxCount: 3, budgetChars: 100 };

	it("keeps everything that fits, in order", () => {
		expect(fitPhotos([photo(1, 30), photo(2, 30)], [], limits)).toMatchObject({
			limitedBy: null,
			images: [photo(1, 30), photo(2, 30)],
		});
	});

	it("stops at the first photo that overflows rather than skipping to a smaller one", () => {
		const fitted = fitPhotos(
			[photo(1, 60), photo(2, 60), photo(3, 10)],
			[],
			limits,
		);
		expect(fitted).toEqual({ images: [photo(1, 60)], limitedBy: "size" });
	});

	it("counts photos already in the draft against both limits", () => {
		expect(
			fitPhotos([photo(1, 10), photo(2, 10)], draftOf(2, 10), limits),
		).toEqual({ images: [photo(1, 10)], limitedBy: "count" });
		expect(
			fitPhotos([photo(1, 50), photo(2, 10)], [photo(9, 60)], limits),
		).toEqual({ images: [], limitedBy: "size" });
	});

	it("keeps the first photo of an empty draft over the budget, and nothing after it", () => {
		expect(fitPhotos([photo(1, 500), photo(2, 1)], [], limits)).toEqual({
			images: [photo(1, 500)],
			limitedBy: "size",
		});
	});

	it("does not give a non-empty draft the first-photo exemption", () => {
		expect(fitPhotos([photo(1, 500)], [photo(9, 1)], limits)).toEqual({
			images: [],
			limitedBy: "size",
		});
	});
});

describe("the limit's arithmetic (the numbers its comment cites)", () => {
	it("is the record cap minus its 4 MiB text headroom", () => {
		expect(PHOTO_BASE64_BUDGET_CHARS).toBe(4 * Math.ceil((32 * 1024 ** 2) / 3));
		expect(PHOTO_BASE64_BUDGET_CHARS).toBe(44_739_244);
	});

	it("holds ten of the largest measured library photo, and four of #477's camera photos", () => {
		const base64 = (bytes: number) => 4 * Math.ceil(bytes / 3);
		expect(MAX_LIBRARY_PHOTOS * base64(2_808_983)).toBeLessThanOrEqual(
			PHOTO_BASE64_BUDGET_CHARS,
		);
		const camera = base64(6_783_677);
		expect(Math.floor(PHOTO_BASE64_BUDGET_CHARS / camera)).toBe(4);
	});
});
