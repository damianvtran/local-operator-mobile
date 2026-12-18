import { Platform } from "react-native";

import type { PromptImage } from "@/contracts";
import {
	type AttachSource,
	type CameraReadiness,
	cameraAnswer,
	cameraPermissionStep,
	fromDataUrl,
	isIosSimulatorSandbox,
	readClipboardImage,
	sniffImageMime,
} from "@/features/session/attach-rule";
import { t } from "@/i18n";
import { PHOTO_RECORD_CHARS } from "@/relay/image-limits";
import { removePastedCopy, removePickedCacheCopy } from "./picker-cache";
import { consumePickerAsset, pickerPrivacy } from "./picker-privacy";

/**
 * The pickers behind the composer's attach sheet, and the one page they all read
 * their image onto (`{ data_b64, mime_type }`).
 *
 * **Three sources, one wire form.** `library` is the platform's modern photo
 * chooser — iOS 14+ `PHPickerViewController`, Android 13+ Photo Picker, through
 * `expo-image-picker` — which is where screenshots and camera-roll photos live
 * and which needs NO photo-library permission on either platform (the plugin is
 * configured to declare nothing; `app.config.ts` has the why). `files` is the
 * document picker this control has used since the session view landed
 * (`expo-file-system`'s `File.pickFileAsync` on native, the browser's own
 * `<input type="file">` on the web target). `paste` reads an image out of the
 * clipboard (`expo-clipboard`'s `getImageAsync`; `navigator.clipboard.read` on
 * the web target). Whichever one produced the image, what the composer adds is
 * the same `{ data_b64, mime_type }` the send path already carries.
 *
 * **Failures are not "cancelled".** A read that fails after the reader chose an
 * image throws, so the composer can say so: collapsing it into `null` would tell
 * the reader nothing happened when their image was lost. `null` means exactly one
 * thing — the reader backed out, or the clipboard held no image.
 *
 * **Not downscaled.** The kit asks for a 1568 px long-edge cap before upload, and
 * none of these three paths resizes: the photo picker's base64 output is its own
 * full-resolution re-encode (not a downscale), and re-encoding needs an image
 * pipeline this app does not have. Oversize images are sent at their original
 * size, which the runtime accepts and refits on its own side (contract § 8.10);
 * the retry envelope refuses to RETAIN one past its own size cap, visibly, rather
 * than dropping it.
 */

/**
 * The most photos one message takes from the photo library.
 *
 * **Why 10 (the invariant, and what it was measured against).** The binding limit
 * is not a count but the sealed draft record (`PHOTO_RECORD_CHARS`,
 * `draft-recovery-vault.ts` throws over it): its photo share is
 * `PHOTO_BASE64_BUDGET_CHARS` = 4·⌈32 MiB/3⌉ = 44,739,244 base64 chars. That
 * budget bounds the DRAFT's own photos and nothing else. The Home record
 * (`startup-runtime.ts`'s `save`) also carries `queue: ContinuationEnvelope[]`,
 * whose envelopes hold their own images, so a queued message with photos plus a
 * draft near the budget can still pass `PHOTO_RECORD_CHARS` and hit
 * `startup storage capacity reached` (`startup-device-store.ts`); that sharing
 * predates this picker and is not accounted for here. Sources:
 * the six stock photos Xcode's simulators ship (n = 6, `DCIM/100APPLE`) are
 * 1,268,382 – 2,808,983 bytes, median 2,200,833, max 2,808,983 = 3,745,312
 * base64 chars, so 10 of the LARGEST measured library photo is 37.5 M chars —
 * under the budget — and a library pick never needs trimming at 10. #477 cites
 * 6,783,677-byte camera photos (9,044,904 base64 chars each); only 4 of those fit and
 * the budget trim (`fitPhotos`) keeps them, so the count never outruns bytes.
 * 10 also bounds what crosses the native bridge in one result: with
 * `base64: true` every selected asset arrives as one JS string at once, so the
 * count is the peak-memory bound (10 × 9.05 M chars ≈ 90 MB worst case, before
 * the trim drops the overflow).
 */
export const MAX_LIBRARY_PHOTOS = 10;

/** The base64 characters of photo a draft may hold: the sealed record minus the
 *  4 MiB of text/metadata headroom `PHOTO_RECORD_CHARS` reserves. */
export const PHOTO_BASE64_BUDGET_CHARS = PHOTO_RECORD_CHARS - 4 * 1024 * 1024;

const draftChars = (draft: readonly PromptImage[]): number =>
	draft.reduce((total, image) => total + image.data_b64.length, 0);

export interface FittedPhotos {
	images: PromptImage[];
	/** What stopped the rest: the count cap, or the byte budget; `null` = all fit. */
	limitedBy: "count" | "size" | null;
}

/**
 * Which of the `picked` photos fit onto a draft that already holds `draft`.
 *
 * In picker order, keep photos while the draft stays within `maxCount` photos and
 * `budgetChars` of base64, and stop at the first that does not (the reader chose
 * an order; keeping a later small photo over an earlier large one would reorder
 * their intent). The FIRST photo of an EMPTY draft is always kept, even over the
 * budget: that is today's one-photo behaviour, and the send path, not the
 * picker, is what refuses a photo too large for the connection.
 */
export const fitPhotos = (
	picked: readonly PromptImage[],
	draft: readonly PromptImage[],
	limits: { maxCount: number; budgetChars: number } = {
		maxCount: MAX_LIBRARY_PHOTOS,
		budgetChars: PHOTO_BASE64_BUDGET_CHARS,
	},
): FittedPhotos => {
	const images: PromptImage[] = [];
	let used = draftChars(draft);
	for (const photo of picked) {
		if (draft.length + images.length >= limits.maxCount)
			return { images, limitedBy: "count" };
		const first = draft.length === 0 && images.length === 0;
		if (!first && used + photo.data_b64.length > limits.budgetChars)
			return { images, limitedBy: "size" };
		used += photo.data_b64.length;
		images.push(photo);
	}
	return { images, limitedBy: null };
};

/** What a library pick may still ask for: the photos left to choose, or why the
 *  draft is already full (so the picker is not opened for nothing). */
const libraryRoom = (
	draft: readonly PromptImage[],
): { remaining: number } | { full: "count" | "size" } => {
	if (draft.length >= MAX_LIBRARY_PHOTOS) return { full: "count" };
	if (draft.length > 0 && draftChars(draft) >= PHOTO_BASE64_BUDGET_CHARS)
		return { full: "size" };
	return { remaining: MAX_LIBRARY_PHOTOS - draft.length };
};

/** The system photo picker: iOS 14+ PHPicker, Android 13+ Photo Picker. The web
 *  target's build has no photo library, and its sheet offers the file input
 *  instead (`attachActions`), so this resolves to that same chooser. */
export const pickImageFromLibrary = async (): Promise<PromptImage | null> =>
	(await pickImagesFromLibrary(1))[0] ?? null;

/** The photos of one open of the system picker, in picker order, asking it for
 *  `limit`; `[]` when the reader backed out. A picker that returns more than
 *  asked is not cut here (`fitPhotos` cuts and says so). The web target's file
 *  input is single-select. */
export const pickImagesFromLibrary = async (
	limit: number,
): Promise<PromptImage[]> => {
	if (Platform.OS === "web") {
		const image = await pickOnWeb();
		return image === null ? [] : [image];
	}
	return pickerPrivacy.run((isCurrent) =>
		pickFromLibraryNative(isCurrent, Math.max(1, limit)),
	);
};

const pickFromLibraryNative = async (
	isCurrent: () => boolean,
	limit: number,
): Promise<PromptImage[]> => {
	// Imported on call: the module is only evaluated on the platform that uses it.
	const { launchImageLibraryAsync } = await import("expo-image-picker");
	if (!isCurrent()) throw new Error("the image could not be read");
	const result = await launchImageLibraryAsync({
		mediaTypes: ["images"],
		// The wire needs the bytes, and the picker can hand them over already
		// base64-encoded — one read instead of a second file-system round trip.
		// Kept over reading each cache copy with `File.base64()` (one asset at a
		// time, lower peak) on purpose: iOS exports `base64` as a JPEG re-encode
		// whatever the source (`MediaHandler.swift`: "consistent format regardless
		// of the source file (e.g. HEIC)"), while the cache copy keeps its own
		// format, which `sniffImageMime` and the runtime are not promised to read.
		// `MAX_LIBRARY_PHOTOS` is what bounds the peak instead.
		base64: true,
		// `limit > 1`, the same pair `pickTeamBridgeImages` sends: Android's Photo
		// Picker treats a limit of 1 as a single pick, and PHPicker enforces
		// `selectionLimit` in its own UI on iOS.
		allowsMultipleSelection: limit > 1,
		selectionLimit: limit,
		// Number badges on iOS 15+ and the Android Photo Picker's ordered mode, so
		// "picker order" (what `fitPhotos` keeps when it trims) is the order the
		// reader tapped, not a guess the platform documents as not guaranteed.
		orderedSelection: true,
	});
	if (result.canceled) return [];
	// Narrowed on the discriminant the API carries, never cast: the cancelled arm
	// has no `assets` at all, and asserting otherwise turns a cancel into a crash.
	const images: PromptImage[] = [];
	// Every returned asset is consumed, even one past `limit` (a picker that hands
	// back more than asked): its cache copy is removed either way
	// (`consumePickerAsset`'s `finally`), and `fitPhotos` then cuts to what the
	// draft can take and says so, instead of the extras vanishing unannounced.
	// All-or-nothing, like `readPastedImages`: one unreadable photo fails the
	// whole pick and the reader is told, rather than a photo vanishing from a
	// strip they have already seen fill.
	let failure: unknown;
	for (const asset of result.assets) {
		try {
			// `base64` is genuinely optional (`string | null`), and an empty payload
			// is the same fact: there are no bytes to attach. Thrown rather than
			// skipped, because "the reader chose nothing" and "the bytes are
			// missing" are different outcomes and only one of them is silent.
			images.push(await consumePickerAsset(asset, removePickedCacheCopy));
		} catch (error) {
			// Keep going: the rest still hold cache copies to remove.
			failure ??= error;
		}
	}
	if (failure !== undefined) throw failure;
	return images;
};

/**
 * Make the camera ready to open, from the reader's press on the Camera row.
 *
 * **iOS permission at the moment of use, never at launch.** iOS needs
 * `NSCameraUsageDescription` and the reader's consent. `launchCameraAsync`
 * REJECTS on iOS when the permission is not already granted rather than asking
 * (`MissingCameraPermissionException`, `ImagePickerModule.swift` at 57.0.20), so
 * the ask has to happen here, first. It runs while the attach sheet is still up,
 * so a refusal lands where the reader is looking: the sheet answers `denied` and
 * offers Open Settings, instead of the sheet closing on a press that did nothing.
 *
 * Android delegates the shutter and confirmation to the system camera. The
 * pinned picker patch checks for a handler before launching ACTION_IMAGE_CAPTURE;
 * our app neither declares nor requests direct camera access.
 */
export const prepareCamera = async (): Promise<CameraReadiness> => {
	if (Platform.OS === "web") return "unavailable";
	if (Platform.OS === "android") return "ready";
	try {
		if (Platform.OS === "ios") {
			const { Paths } = await import("expo-file-system");
			if (isIosSimulatorSandbox(Paths.document.uri)) return "unavailable";
		}
		const picker = await import("expo-image-picker");
		// The read first: it never prompts, so a reader who already decided is not
		// asked again, and a refusal the OS will not re-ask goes straight to Settings.
		const current = await picker.getCameraPermissionsAsync();
		const step = cameraPermissionStep(current);
		if (step === "granted") return "ready";
		if (step === "denied") return "denied";
		const asked = await picker.requestCameraPermissionsAsync();
		// `canAskAgain` decides between "ask again next press" and "only Settings
		// can undo this" — see `cameraAnswer`.
		return cameraAnswer(asked);
	} catch {
		// A thrown check is not a missing camera (U3): retryable, see `failed`.
		return "failed";
	}
};

/**
 * Take one photo with the system camera UI and read it onto the wire form, or
 * `null` when the reader backed out.
 *
 * The SAME path as a picked photo, on purpose: the same picker module, the same
 * options (`base64` so the bytes come back in one read, single image), the same
 * privacy gate (`pickerPrivacy.run` — a capture that returns after sign-out is
 * refused like a late pick) and the same `consumePickerAsset`, which sniffs the
 * real MIME type and deletes the picker's cache copy before the bytes are
 * handed over. The composer then stages it on the one chip strip, so size
 * handling, preview, removal and upload are the photo library's, unchanged.
 *
 * Only ever called after `prepareCamera` answered `ready`; a launch that still
 * throws reaches `cameraFailureLine`: a missing Android handler is distinct
 * from a retryable launch error and neither is a silent cancellation.
 */
export const takePhotoWithCamera = async (): Promise<PromptImage | null> => {
	if (Platform.OS === "web") return null;
	return pickerPrivacy.run(async (isCurrent) => {
		const { launchCameraAsync } = await import("expo-image-picker");
		if (!isCurrent()) throw new Error("the image could not be read");
		const result = await launchCameraAsync({
			mediaTypes: ["images"],
			base64: true,
			allowsEditing: false,
		});
		if (result.canceled) return null;
		return consumePickerAsset(result.assets[0], removePickedCacheCopy);
	});
};

/**
 * Read the images a reader pasted INTO THE MESSAGE FIELD (`expo-paste-input`
 * hands over `file://` URIs of copies it wrote), onto the wire form.
 *
 * The same privacy path as a pick: `pickerPrivacy.run` refuses a paste that
 * lands after sign-out, and every copy is deleted once read (`removePastedCopy`)
 * whether or not the read worked, so no clipboard image is left in the cache.
 * All-or-nothing: if any image of a multi-image paste fails, none is attached
 * and the reader is told, rather than half the paste vanishing without a word.
 */
export const readPastedImages = (uris: string[]): Promise<PromptImage[]> =>
	pickerPrivacy.run(async (isCurrent) => {
		const { File } = await import("expo-file-system");
		const images: PromptImage[] = [];
		let failure: unknown;
		for (const uri of uris) {
			try {
				if (!isCurrent()) throw new Error("the image could not be read");
				const file = new File(uri);
				const data = await file.base64();
				if (data.length === 0) throw new Error("the image could not be read");
				images.push({
					data_b64: data,
					mime_type: sniffImageMime(data, file.type ?? ""),
				});
			} catch (error) {
				failure ??= error;
			} finally {
				try {
					await removePastedCopy(uri);
				} catch (error) {
					failure ??= error;
				}
			}
		}
		if (failure !== undefined) throw failure;
		return images;
	});

/**
 * Read an image from the source the reader chose on the attach sheet.
 *
 * One dispatcher for the two hosts that own an attach handler (the session's
 * `use-composer.ts` and the home composer in `home.tsx`). They each had their
 * own three-way ternary over the sources; a fourth source written twice is how
 * one host ends up attaching camera photos while the other silently reads Files.
 */
export const readImageFrom = (
	source: AttachSource,
): Promise<PromptImage | null> => {
	switch (source) {
		case "library":
			return pickImageFromLibrary();
		case "camera":
			return takePhotoWithCamera();
		case "paste":
			return pasteImage();
		case "files":
			return pickImageFromFiles();
	}
};

export interface AttachRead {
	/** In picker order; empty when the reader backed out or nothing fit. */
	images: PromptImage[];
	/** A plain sentence for the composer's own line when the draft could not take
	 *  everything the reader chose (or the picker was not opened); else `null`. */
	notice: string | null;
}

/**
 * Read the photos the reader chose on the attach sheet, for a draft that
 * already holds `draft()`: the multi-photo form of `readImageFrom`, shared by
 * the session and home composers so neither carries its own copy of the rule.
 *
 * The library opens ONE picker for as many photos as the draft still has room
 * for, and returns what fit (`fitPhotos`). Every other source is one image
 * through `readImageFrom`, unchanged. `draft` is a getter, read twice: before
 * the picker (how many may be asked for) and after it (what is actually in the
 * draft now), so a closure over an old render cannot over-fill.
 */
export const readImagesFrom = async (
	source: AttachSource,
	draft: () => readonly PromptImage[],
): Promise<AttachRead> => {
	if (source !== "library") {
		const image = await readImageFrom(source);
		return { images: image === null ? [] : [image], notice: null };
	}
	const room = libraryRoom(draft());
	if ("full" in room) return { images: [], notice: fullNotice(room.full) };
	const picked = await pickImagesFromLibrary(room.remaining);
	if (picked.length === 0) return { images: [], notice: null };
	const fitted = fitPhotos(picked, draft());
	return {
		images: fitted.images,
		notice:
			fitted.limitedBy === null
				? null
				: fitted.images.length === 0
					? fullNotice(fitted.limitedBy)
					: fitted.limitedBy === "count"
						? t("mobile.session.composer.photos_trimmed", {
								kept: fitted.images.length,
								picked: picked.length,
								max: MAX_LIBRARY_PHOTOS,
							})
						: t("mobile.session.composer.photos_trimmed_size", {
								kept: fitted.images.length,
								picked: picked.length,
							}),
	};
};

const fullNotice = (by: "count" | "size"): string =>
	by === "count"
		? t("mobile.session.composer.photos_full", { max: MAX_LIBRARY_PHOTOS })
		: t("mobile.session.composer.photos_full_size");

/** The document picker path (native) / the browser's file input (web) — the
 *  chooser this control has had since the session view landed, unchanged. */
export const pickImageFromFiles = async (): Promise<PromptImage | null> =>
	Platform.OS === "web" ? pickOnWeb() : pickFromFilesNative();

/** The platform document picker, through `expo-file-system`. */
const pickFromFilesNative = async (): Promise<PromptImage | null> => {
	// Imported on call: the module is only evaluated on the platform that uses it.
	const { File } = await import("expo-file-system");
	const picked = await File.pickFileAsync({ mimeTypes: ["image/*"] });
	// Narrowed on the discriminant the API carries, never cast: the cancelled arm's
	// `result` is `null`, and asserting otherwise turns a cancel into a crash.
	if (picked.canceled) return null;
	const file = picked.result;
	return {
		data_b64: await file.base64(),
		mime_type: file.type || "image/jpeg",
	};
};

/**
 * The browser's own picker. Resolves `null` on cancel (the `cancel` event).
 *
 * **Why the input is put in the document.** This used to click a DETACHED
 * `<input type="file">`. A browser opens its chooser for that, but nothing that
 * finds file inputs through the document can: browser automation (QA could not
 * attach an image to the compiled web build at all, PR #206 Q2) and assistive
 * tooling both look the input up in the page, and a detached one is not there.
 * Expo's own web image picker appends its input for the same reason. Attached,
 * the browser also dispatches the chooser's `cancel` to it like any page
 * element, which is what lets an abandoned chooser settle this promise — and the
 * composer's `finally` clear `attaching` — instead of leaving Attach and Clear
 * disabled until a reload.
 *
 * **Constraints.** The input is hidden visually AND from the accessibility tree
 * (`aria-hidden`, out of tab order): the sheet row the reader pressed is the
 * control, and a second, invisible "choose file" stop would be noise. It is
 * clipped off-screen rather than `display: none`, which some engines (older
 * WebKit) refuse to open a chooser for. It is removed on EVERY settle path —
 * change, cancel, a throwing `click()` — before the file is read, so repeated
 * picks never accumulate stale inputs and a later pick can never be answered
 * by an earlier one. There is no focus-return or timer fallback for browsers
 * that never fire `cancel`: this codebase has no such pattern and no measured
 * threshold to set one by. `accept` and single selection are unchanged.
 */
const pickOnWeb = (): Promise<PromptImage | null> =>
	new Promise((resolve, reject) => {
		const input = document.createElement("input");
		input.type = "file";
		input.accept = "image/*";
		input.setAttribute("aria-hidden", "true");
		input.tabIndex = -1;
		Object.assign(input.style, {
			position: "fixed",
			left: "-10000px",
			top: "0",
			width: "1px",
			height: "1px",
			opacity: "0",
			pointerEvents: "none",
		});
		const detach = () => {
			input.removeEventListener("cancel", onCancel);
			input.removeEventListener("change", onChange);
			input.remove();
		};
		const onCancel = () => {
			detach();
			resolve(null);
		};
		const onChange = () => {
			// Captured before detaching: the `File` outlives its input element.
			const file = input.files?.[0];
			detach();
			if (!file) {
				resolve(null);
				return;
			}
			readWebImageFile(file).then(resolve, reject);
		};
		input.addEventListener("cancel", onCancel);
		input.addEventListener("change", onChange);
		document.body.appendChild(input);
		try {
			input.click();
		} catch (error) {
			detach();
			reject(error);
		}
	});

/**
 * Read one web `File` — from the file input, a paste event, or the clipboard —
 * into the wire form.
 *
 * Exported because three callers now share it, and the rule it composes (the
 * data URL's own type header wins over the reported one) is the same rule
 * `attach-rule.ts` tests: a browser reports `""` for some images, and the relay
 * needs a real type to forward the attachment to a model.
 */
export const readWebImageFile = async (file: File): Promise<PromptImage> => {
	const url = await readBlobAsDataUrl(file);
	return fromDataUrl(url, file.type);
};

/** `FileReader.readAsDataURL` as a promise. Written once: the file input, the
 *  paste event and the clipboard read all decode the same way. `readAsDataURL`
 *  always yields a string, narrowed rather than cast, because the property's
 *  declared type also admits an ArrayBuffer. */
const readBlobAsDataUrl = (blob: Blob): Promise<string> =>
	new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.addEventListener("load", () => {
			const result = reader.result;
			if (typeof result !== "string") {
				reject(new Error("the image could not be read"));
				return;
			}
			resolve(result);
		});
		reader.addEventListener("error", () =>
			reject(new Error("the image could not be read")),
		);
		reader.readAsDataURL(blob);
	});

/**
 * Read an image out of the clipboard, or `null` when the clipboard holds none.
 *
 * **Two indistinguishable `null` arms, on purpose.** `getImageAsync` answers
 * `null` both when there is no image and when iOS 16+ denies the paste — the
 * platform offers no way to tell them apart (its own documentation says so), so
 * the composer's sentence for `null` reports only the outcome and never blames
 * the clipboard's contents for a denial.
 */
export const pasteImage = async (): Promise<PromptImage | null> =>
	Platform.OS === "web" ? pasteOnWeb() : pasteOnNative();

const pasteOnNative = async (): Promise<PromptImage | null> => {
	// Imported on call, like the pickers: evaluated only where it exists. The
	// read itself (format, null arms) is `readClipboardImage`'s, shared with the
	// composer's paste chip and covered by a test that needs no device.
	const Clipboard = await import("expo-clipboard");
	return readClipboardImage(Clipboard);
};

const pasteOnWeb = async (): Promise<PromptImage | null> => {
	/* The Clipboard API needs a secure context and a user gesture. The sheet
	 * press is the gesture and localhost is a secure context; a browser without
	 * the API (or without permission) lands on `null` — the same reading as "no
	 * image on the clipboard", which is the sentence the composer shows. The
	 * web target ALSO listens for a real paste event (the composer's own
	 * listener), which is the path that does not need this API at all. */
	const clipboard = globalThis.navigator?.clipboard;
	if (typeof clipboard?.read !== "function") return null;
	const items = await clipboard.read();
	for (const item of items) {
		const type = item.types.find((candidate) => candidate.startsWith("image/"));
		if (type === undefined) continue;
		const blob = await item.getType(type);
		return fromDataUrl(await readBlobAsDataUrl(blob), type);
	}
	return null;
};
