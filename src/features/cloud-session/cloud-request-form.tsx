import { Check } from "lucide-react-native";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import type {
	CloudDecision,
	RequestAction,
	RequestItem,
} from "@/connection/cloud-requests";
import { t } from "@/i18n";
import { CONTROL } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { Button } from "@/ui/components/button";
import { TOUCH_FLOOR } from "@/ui/layout";
import { choiceRowClasses, cx } from "@/ui/variants";

type Field = {
	id: string;
	question: string;
	options: { label: string; description?: string }[];
	recommended?: number | null;
	recommended_all?: unknown;
	multi: boolean;
};
type Cell = { picked: string[]; text: string; skipped: boolean };
const blank: Cell = { picked: [], text: "", skipped: false };

function Question({
	field,
	cell,
	onChange,
	blocking,
}: {
	field: Field;
	cell: Cell;
	onChange: (next: Cell) => void;
	blocking: boolean;
}) {
	const checkInk = useTokenColor("on-accent");
	const placeholder = useTokenColor("ink-muted");
	const { picked, text, skipped } = cell;
	const { multi, options } = field;
	const choose = (label: string) => {
		const values = new Set(picked);
		if (values.has(label)) values.delete(label);
		else values.add(label);
		onChange(
			multi ? { ...cell, picked: [...values] } : { ...blank, picked: [label] },
		);
	};
	return (
		<View className="gap-2">
			<Text className="text-body font-medium text-ink">{field.question}</Text>
			{!skipped ? (
				<>
					{multi ? (
						<Text className="text-body-sm text-ink-dim">
							{t("mobile.asks.choose_any")}
						</Text>
					) : null}
					{options.map(({ label, description }, index) => {
						const selected = picked.includes(label);
						const recommended =
							field.recommended === index ||
							(Array.isArray(field.recommended_all) &&
								field.recommended_all.includes(index));
						const classes = choiceRowClasses({ multi, selected });
						return (
							<Pressable
								key={label}
								accessibilityRole={multi ? "checkbox" : "radio"}
								accessibilityState={{ checked: selected }}
								accessibilityLabel={[
									label,
									description,
									recommended ? t("mobile.asks.recommended_tag") : null,
								]
									.filter(Boolean)
									.join(". ")}
								onPress={() => choose(label)}
								className={classes.row}
								style={{ minHeight: TOUCH_FLOOR }}
							>
								<View className={classes.edgeSlot}>
									<View className={classes.edge} />
								</View>
								<View className="min-w-0 flex-1 justify-center gap-1 p-2">
									<Text className={cx("text-body", classes.label)}>
										{label}
										{recommended ? ` ${t("mobile.asks.recommended")}` : null}
									</Text>
									{description ? (
										<Text
											className={cx(
												"text-body-sm",
												selected ? "text-ink" : classes.note,
											)}
										>
											{description}
										</Text>
									) : null}
								</View>
								<View className="justify-center pe-2" aria-hidden>
									<View className={classes.indicator}>
										{selected ? (
											<Check color={checkInk} size={14} strokeWidth={3} />
										) : null}
									</View>
								</View>
							</Pressable>
						);
					})}
					{!options.length || !blocking ? (
						<TextInput
							multiline
							value={text}
							onChangeText={(value) =>
								onChange({ ...cell, text: value, picked: multi ? picked : [] })
							}
							placeholder={t(
								options.length
									? "mobile.asks.other_hint"
									: "mobile.asks.answer_placeholder",
							)}
							placeholderTextColor={placeholder}
							accessibilityLabel={t("mobile.asks.answer_label", {
								question: field.question,
							})}
							autoComplete="off"
							style={{ minHeight: TOUCH_FLOOR }}
							className="rounded-sm border border-border-control bg-elevated px-3 py-2 text-body text-ink"
						/>
					) : null}
				</>
			) : null}
			{!blocking ? (
				<Button
					label={t(skipped ? "mobile.asks.unskip" : "mobile.asks.skip")}
					variant="quiet"
					testID={CONTROL.cloudSkip}
					onPress={() => onChange({ ...cell, skipped: !skipped })}
				/>
			) : null}
		</View>
	);
}

/** A review lasts only for this mounted item revision. In particular, no
 * Cloud text enters local ask drafts, chat, the outbox, or the signing path. */
export function CloudRequestForm({
	item,
	actions,
	disabled,
	onSend,
}: {
	item: RequestItem;
	actions: RequestAction[];
	disabled: boolean;
	onSend: (decision: CloudDecision) => void;
}) {
	const [cells, setCells] = useState(new Map<string, Cell>());
	const [dismissing, setDismissing] = useState(false);
	const { ask, gate } = item;
	const revising = actions.includes("ask_revise");
	const blocking = actions.includes("ask_answer");
	const replying = revising || blocking || actions.includes("ask_respond");
	const fields: Field[] = !replying
		? []
		: gate
			? [
					{
						...gate,
						id: gate.request_id,
						question: gate.detail || gate.title,
						multi: false,
					},
				]
			: (ask?.questions ?? []);
	const values = fields.map((field) => {
		const { picked, text, skipped } = cells.get(field.id) ?? blank;
		const answer = skipped
			? []
			: [...new Set(text.trim() ? [...picked, text] : picked)];
		return { id: field.id, answer, ready: skipped || answer.length > 0 };
	});
	const ready = values.length > 0 && values.every((v) => v.ready);
	const submit = () => {
		if (!ready) return;
		if (blocking) {
			const value = values[0]?.answer[0];
			if (value) onSend({ action: "ask_answer", value });
		} else
			onSend({
				action: revising ? "ask_revise" : "ask_respond",
				answers: Object.fromEntries(values.map((v) => [v.id, v.answer])),
			});
	};
	if (dismissing && actions.includes("ask_dismiss"))
		return (
			<View className="gap-2">
				<Text className="text-body font-semibold text-ink">
					{t("mobile.asks.dismiss_title", {
						count: fields.length || ask?.questions.length || 1,
					})}
				</Text>
				<Button
					variant="outline"
					label={t("mobile.asks.dismiss_reason.moot")}
					onPress={() => onSend({ action: "ask_dismiss", reason: "moot" })}
					disabled={disabled}
					testID={CONTROL.cloudMoot}
				/>
				<Button
					variant="outline"
					label={t("mobile.asks.dismiss_reason.chat")}
					onPress={() =>
						onSend({ action: "ask_dismiss", reason: "answered_in_chat" })
					}
					disabled={disabled}
					testID={CONTROL.cloudAnsweredInChat}
				/>
				<Button
					variant="quiet"
					label={t("mobile.common.cancel")}
					onPress={() => setDismissing(false)}
					testID={CONTROL.cloudCancel}
				/>
			</View>
		);
	return (
		<View className="gap-3">
			{fields.map((field) => (
				<Question
					key={field.id}
					field={field}
					blocking={blocking}
					cell={cells.get(field.id) ?? blank}
					onChange={(next) =>
						setCells((before) => new Map(before).set(field.id, next))
					}
				/>
			))}
			{replying || actions.includes("ask_decline") ? (
				<Text className="text-body-sm text-ink-dim">
					{t("mobile.cloud_requests.remote")}
				</Text>
			) : null}
			{replying ? (
				<Button
					disabled={disabled || !ready}
					label={t(
						revising
							? "mobile.cloud_requests.revise"
							: fields.length > 1
								? "mobile.asks.send_answers"
								: "mobile.asks.send_answer",
					)}
					onPress={submit}
					testID={CONTROL.cloudSubmit}
				/>
			) : null}
			{actions.includes("deny") ? (
				<Button
					variant="outline"
					label={t("mobile.cloud_requests.deny")}
					onPress={() => onSend({ action: "deny" })}
					disabled={disabled}
					testID={CONTROL.cloudDeny}
				/>
			) : null}
			{actions.includes("ask_decline") ? (
				<Button
					variant="outline"
					label={t("mobile.asks.decline")}
					accessibilityHint={t("mobile.asks.decline_hint")}
					onPress={() => onSend({ action: "ask_decline" })}
					disabled={disabled}
					testID={CONTROL.cloudDecline}
				/>
			) : null}
			{actions.includes("ask_dismiss") ? (
				<Button
					variant="quiet"
					label={t(
						item.state === "open"
							? "mobile.asks.dismiss_open"
							: "mobile.asks.dismiss",
					)}
					onPress={() =>
						item.state === "open"
							? setDismissing(true)
							: onSend({ action: "ask_dismiss" })
					}
					disabled={disabled}
					testID={CONTROL.cloudDismiss}
				/>
			) : null}
		</View>
	);
}
