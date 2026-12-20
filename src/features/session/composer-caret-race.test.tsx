/**
 * Issue #544: the first character typed right after tapping the compact pill
 * landed at the END of the draft ("Open" came out as "penO").
 *
 * WHY A MODEL. The Node test host cannot mount the real `Composer` or a native
 * `TextInput`, so this mounts a small component that holds exactly the two
 * pieces that raced, in the composer's own words:
 *
 *  - the composer's `restoreCaretAt` state, its clearing effect and the way it
 *    feeds `fieldSelectionOverride` (composer.tsx, "Where the caret goes when a
 *    tap on the scroll-made pill opens the card"), using the REAL helper; and
 *  - react-native 0.86.3's `useTextInputStateSynchronization`
 *    (Libraries/Components/TextInput/TextInput.js): a layout effect that sends
 *    the native `setTextAndSelection` command whenever the `selection` PROP
 *    differs from the last selection the native view reported.
 *
 * It asserts on the commands the native view would receive. A command that puts
 * the caret anywhere but the end of what was typed is the bug.
 */
import {
	act,
	createElement,
	useEffect,
	useLayoutEffect,
	useState,
} from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { fieldSelectionOverride } from "@/features/session/composer-presentation";
import { installDomShim } from "@/testing/dom-shim";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Selection = { start: number; end: number };
type Command = { selection: Selection; draft: string };

/** The surface the test drives, as the native field would. */
type Field = {
	/** The reader taps the pill (composer.tsx pill catcher `onPress`). */
	tapPill: () => void;
	/** Native `onChange`: the text the reader just typed. */
	change: (text: string) => void;
	/** Native `onSelectionChange`: where the caret now is. */
	report: (caret: number) => void;
};

const mount = async (opening: string) => {
	const commands: Command[] = [];
	let field!: Field;
	const Harness = () => {
		const [draft, setDraft] = useState(opening);
		const [restoreCaretAt, setRestoreCaretAt] = useState<number | null>(null);
		const [lastNative, setLastNative] = useState<Selection>({
			start: -1,
			end: -1,
		});
		/* composer.tsx: "An edit moved the end: the remembered caret is stale." */
		useEffect(() => {
			setRestoreCaretAt((at) =>
				at !== null && at !== draft.length ? null : at,
			);
		}, [draft]);
		const selection = fieldSelectionOverride({
			shrunkPill: false,
			restoreCaretAt,
			draftLength: draft.length,
		});
		/* TextInput.js: send the prop to native when it differs from the last report. */
		useLayoutEffect(() => {
			if (
				selection !== null &&
				(lastNative.start !== selection.start ||
					lastNative.end !== selection.end)
			) {
				commands.push({ selection, draft });
				setLastNative(selection);
			}
		}, [selection, lastNative, draft]);
		field = {
			tapPill: () => setRestoreCaretAt(draft.length),
			change: setDraft,
			report: (caret) => {
				/* composer.tsx `releaseRestoredCaret`. */
				if (restoreCaretAt !== null && caret === restoreCaretAt)
					setRestoreCaretAt(null);
				setLastNative({ start: caret, end: caret });
			},
		};
		return null;
	};
	const dom = installDomShim();
	const root = createRoot(dom.container as Element);
	await act(async () => root.render(createElement(Harness)));
	return {
		field: () => field,
		commands,
		close: async () => {
			await act(async () => root.unmount());
			dom.dispose();
		},
	};
};

/** Both native events handled in ONE render: the JS thread was busy. */
const together = (view: Awaited<ReturnType<typeof mount>>, text: string) =>
	act(async () => {
		view.field().change(text);
		view.field().report(text.length);
	});
/** The same two events, each handled and flushed before the next arrives. */
const apart = async (view: Awaited<ReturnType<typeof mount>>, text: string) => {
	await act(async () => view.field().change(text));
	await act(async () => view.field().report(text.length));
};

describe("the first keystroke after tapping the pill (issue #544)", () => {
	it("never moves the caret off the end when the change and the selection report share a render", async () => {
		const view = await mount("");
		await act(async () => view.field().tapPill());
		/* The focus-time command, if any, is not what this test is about. */
		view.commands.length = 0;
		for (const text of ["O", "Op", "Ope", "Open"]) await together(view, text);
		expect(view.commands).toEqual([]);
		await view.close();
	});

	it("never moves the caret when the events arrive one render apart", async () => {
		const view = await mount("");
		await act(async () => view.field().tapPill());
		view.commands.length = 0;
		for (const text of ["O", "Op", "Ope", "Open"]) await apart(view, text);
		expect(view.commands).toEqual([]);
		await view.close();
	});

	it("does not force a caret into an empty draft at all", async () => {
		const view = await mount("");
		await act(async () => view.field().tapPill());
		expect(view.commands).toEqual([]);
		await view.close();
	});

	it("still opens a whitespace-only pill with the caret at the end, and lets go on the first edit", async () => {
		const view = await mount("  ");
		await act(async () => view.field().tapPill());
		expect(view.commands).toEqual([
			{ selection: { start: 2, end: 2 }, draft: "  " },
		]);
		view.commands.length = 0;
		await together(view, "  O");
		expect(view.commands).toEqual([]);
		await view.close();
	});

	it("opens a pill that holds words with the caret at the end, and lets go on the first edit", async () => {
		const view = await mount("hello");
		await act(async () => view.field().tapPill());
		expect(view.commands).toEqual([
			{ selection: { start: 5, end: 5 }, draft: "hello" },
		]);
		view.commands.length = 0;
		await together(view, "hello!");
		expect(view.commands).toEqual([]);
		await view.close();
	});
});
