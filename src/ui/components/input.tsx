import { useRef } from "react";
import {
	Platform,
	Text,
	TextInput,
	type TextInputProps,
	View,
} from "react-native";

import { ROLE, state } from "@/ui/a11y";
import { useKeyboardAppearance, useTokenColor } from "@/ui/appearance";
import type { ComposedDirProps } from "@/ui/direction";
import { TOUCH_FLOOR } from "@/ui/layout";
import { cx, type FieldState, fieldClasses } from "@/ui/variants";

/**
 * A single-line text field.
 *
 * Three constraints from docs/design/components.md § 4 and § 0.1 that the
 * component enforces rather than documents:
 *
 *   - **`body` = 16pt, always.** Below 16 the OS zooms the page on focus, which
 *     moves the layout under the reader's thumb. The type step is not a prop.
 *   - **The border is `border-control`**, because on a plain ground it is the
 *     field's only boundary — a structural rule, not decoration.
 *   - **A placeholder is never the only label.** `label` is required and rendered
 *     as the accessible name; the placeholder is a hint, and the type reflects
 *     that by not allowing a placeholder-only field. `hideLabel` drops only the
 *     painted line, never the accessible name (same contract as `Textarea`).
 */
export type InputProps = {
	/** The field's accessible name. Required: a placeholder cannot be one. */
	label: string;
	/** Keep `label` as the field's ACCESSIBLE NAME only and do not paint it above
	 *  the box. For a pinned search field whose placeholder already says what it
	 *  filters and where a label line costs a whole text line above the results
	 *  (model sheet sticky section headers). Default `false`: unchanged. */
	hideLabel?: boolean;
	value: string;
	onChangeText: (value: string) => void;
	placeholder?: string;
	/** The paragraph direction a placeholder that STARTS with a Latin token has to
	 *  state for itself, from `useComposedDir()` (`@/ui/direction`) — opt-in like
	 *  `Button.labelDir`; omitted, the field is unchanged.
	 *
	 *  WHY only while the value is empty: react-native-web renders the field with
	 *  `dir="auto"`, and HTML `dir=auto` takes the direction from the field's VALUE,
	 *  ignoring the placeholder. So an empty field on an RTL page whose placeholder
	 *  opens with a Latin token (the Urdu password hint) lays the hint out
	 *  left-to-right. Applied only while `value === ""`, it fixes the hint without
	 *  touching what the reader types: once there is a value the prop emits NO
	 *  `dir`, so typed bytes, caret and `secureTextEntry` behave exactly as before.
	 *  Never pass a hard-coded `rtl` here — it states the page's direction. */
	placeholderDir?: ComposedDirProps;
	/** `invalid` adds `border-danger`; the adjacent message is the caller's, in
	 * `body-sm`, because colour alone never carries failure. */
	invalid?: boolean;
	disabled?: boolean;
	secureTextEntry?: boolean;
	/** Disable system autofill for a one-use, non-account secret. */
	noAutofill?: boolean;
	/** URLs, hosts and ids are typed without the keyboard's automatic
	 *  capitalisation — a capitalised hostname is a different string. */
	autoCapitalize?: TextInputProps["autoCapitalize"];
	autoFocus?: boolean;
	/** A handle to the platform field, for the one caller that must FOCUS it —
	 *  the find sheet, which puts the caret in the box the moment it opens (the
	 *  `Textarea`'s `fieldRef`, one control over). Optional: every other caller
	 *  leaves it out and the internal ref is used as before. */
	fieldRef?: React.RefObject<TextInput | null>;
	onSubmitEditing?: () => void;
	returnKeyType?: TextInputProps["returnKeyType"];
	/** Monospaced 16 pt technical input, with an explicit LTR base direction
	 * when the value is a code rather than prose. */
	mono?: boolean;
	direction?: "ltr";
	/** A hard character bound — for a field whose value has the same bound on
	 *  the wire (the find sheet's 256, the desktop route's own `q` bound), so a
	 *  paste is cut the way typing is rather than refused later. */
	maxLength?: number;
	/** A one-time code field: the number pad, and the platform's code autofill
	 *  (`one-time-code`) offered instead of a password suggestion. */
	oneTimeCode?: boolean;
	testID: string;
};

export const Input = ({
	label,
	hideLabel = false,
	value,
	onChangeText,
	placeholder,
	placeholderDir,
	invalid = false,
	disabled = false,
	secureTextEntry,
	noAutofill,
	autoFocus,
	autoCapitalize,
	fieldRef,
	onSubmitEditing,
	returnKeyType,
	maxLength,
	mono = false,
	direction,
	oneTimeCode = false,
	testID,
}: InputProps) => {
	const inputRef = useRef<TextInput | null>(null);
	const resolvedRef = fieldRef ?? inputRef;
	const fieldState: FieldState = disabled
		? "disabled"
		: invalid
			? "invalid"
			: "rest";
	// A placeholder is `ink-muted`, and React Native takes it as a colour VALUE
	// rather than a class, so it comes from the token the same way an icon colour
	// does — there is no class name to hang it on.
	const placeholderColour = useTokenColor("ink-muted");
	const keyboardAppearance = useKeyboardAppearance();
	/* Widened to `object` for the reason `Button` gives: `dir` is a
	 *  react-native-web prop that React Native's `TextInputProps` does not declare.
	 *  Empty object once anything is typed — see `placeholderDir`.
	 *
	 *  ONLY the web `dir` is forwarded. On native `useComposedDir()` answers with a
	 *  `writingDirection` style (`@/ui/direction`), and spread here it would replace
	 *  this field's own `style` (the touch floor). Whether a native TextInput's
	 *  placeholder honours `writingDirection` at all is not established, so the
	 *  native placeholder keeps its pre-#257 behaviour rather than gain an
	 *  unmeasured style on a password field. */
	const emptyDir: object =
		value === "" && placeholderDir?.dir ? { dir: placeholderDir.dir } : {};
	const explicitDir: object =
		direction && Platform.OS === "web" ? { dir: direction } : {};
	return (
		<View className="gap-1.5">
			{/* Visible label as well as the accessible name: a reader who can see the
			 * field needs to know what it wants without reading the placeholder,
			 * which disappears the moment they type. Suppressed only by explicit
			 * `hideLabel`; `accessibilityLabel={label}` below never drops. */}
			{hideLabel ? null : (
				<Text className="text-body-sm text-ink-muted">{label}</Text>
			)}
			<TextInput
				ref={resolvedRef}
				className={cx(fieldClasses(fieldState), mono && "font-mono")}
				/* The platform floor, measured as BOX height — 48 wherever `Platform.OS`
				 *  is not iOS, which includes the web/audit profile. `fieldClasses`
				 *  carries `min-h-11` for the native iOS case; this is what makes the
				 *  measured box right on the build the audit reads (D6: fields and chips
				 *  all measured 44 there while the Button beside them measured 48). */
				style={[
					{ minHeight: TOUCH_FLOOR },
					mono ? { fontSize: 16 } : null,
					direction ? { writingDirection: direction } : null,
				]}
				accessibilityRole={ROLE.text}
				accessibilityLabel={label}
				accessibilityState={state({ disabled })}
				value={value}
				onChangeText={onChangeText}
				placeholder={placeholder}
				placeholderTextColor={placeholderColour}
				{...emptyDir}
				{...explicitDir}
				keyboardAppearance={keyboardAppearance}
				editable={!disabled}
				secureTextEntry={secureTextEntry}
				{...(noAutofill
					? {
							importantForAutofill: "no" as const,
							autoComplete: "off" as const,
							autoCorrect: false,
						}
					: {})}
				{...(oneTimeCode
					? {
							keyboardType: "number-pad" as const,
							/* RN maps it per platform: iOS `oneTimeCode`, Android
							 *  `sms-otp`, web `autocomplete="one-time-code"`. */
							autoComplete: "one-time-code" as const,
						}
					: {})}
				autoFocus={autoFocus}
				autoCapitalize={autoCapitalize}
				onSubmitEditing={onSubmitEditing}
				returnKeyType={returnKeyType}
				maxLength={maxLength}
				testID={testID}
			/>
		</View>
	);
};
