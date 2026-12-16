import { Check, ChevronDown, ChevronUp, Pencil, X } from "lucide-react-native";
import { createContext, useCallback, useContext } from "react";
import { Pressable, Text, View } from "react-native";
import { useLocaleFrame } from "@/features/auth/connection-provider";
import {
	answer,
	formatAnswers,
	type InlineReplies,
	ReplyAnchorContext,
	replyKey,
} from "@/features/session/inline-replies";
import type { InlineReply } from "@/features/session/inline-ui-parts";
import { t } from "@/i18n";
import { useTokenColor } from "@/ui/appearance";
import { TOUCH_FLOOR } from "@/ui/layout";

export const InlineReplyHost = createContext<{
	replies: InlineReplies;
	busy: boolean;
} | null>(null);

const target = { minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR };
const quietButton =
	"items-center justify-center rounded-sm active:bg-row-hover web:focus-visible:border-accent";

/** No pressable wrapper around the card, and no rich links or routes in
 * model-authored labels. The only effect of a tap here is local editing. */
export function InlineReplyCard({
	messageId,
	index,
	card,
	fallback,
}: {
	messageId?: string;
	index: number;
	card: InlineReply;
	fallback: string;
}) {
	useLocaleFrame();
	const host = useContext(InlineReplyHost);
	const accent = useTokenColor("accent");
	const key = messageId && replyKey(messageId, index, card);
	const register = useContext(ReplyAnchorContext);
	const anchor = useCallback(
		(node: View | null) => {
			if (key) register?.(key, node, card.title);
		},
		[key, register, card.title],
	);
	if (!key || !host?.replies.cards.has(key))
		return (
			<Text selectable className="text-body text-ink">
				{fallback}
			</Text>
		);
	const { replies, busy } = host;
	const disabled = busy || replies.blocked;
	const { values, review, answered } = replies.progress(key);
	const canReview =
		card.type === "preferences" &&
		(!!formatAnswers(card, values) || !!review?.text);
	const expanded = !replies.collapsed?.has(key);
	const locked = busy && replies.activeKey === key;
	const Chevron = expanded ? ChevronUp : ChevronDown;
	const heading = (
		<Pressable
			ref={expanded ? anchor : undefined}
			accessibilityRole="button"
			accessibilityLabel={card.title}
			accessibilityState={{ expanded, disabled: locked }}
			aria-expanded={expanded}
			disabled={locked}
			onPress={() => replies.toggle(key)}
			style={target}
			className="flex-row items-center gap-2 rounded-sm active:bg-row-hover web:focus-visible:border-accent"
		>
			<Text className="flex-1 text-body-lg font-medium text-ink">
				{card.title}
			</Text>
			{answered ? <Check color={accent} size={18} aria-hidden /> : null}
			<Chevron color={accent} size={18} aria-hidden />
		</Pressable>
	);
	if (!expanded)
		return (
			<View className="rounded-sm border border-hairline bg-surface px-3">
				{heading}
			</View>
		);
	return (
		<View className="gap-3 rounded-sm border border-hairline bg-surface px-3 pb-3">
			<View className="gap-1">
				{heading}
				{card.description ? (
					<Text className="text-body-sm text-ink-muted">
						{card.description}
					</Text>
				) : null}
			</View>
			{card.type === "actions" ? (
				<View className="gap-1.5">
					{card.items.map((item, at) => {
						const { prompt } = item;
						// Duplicate action labels are legal: these positions are fixed
						// within a decoded, immutable card.
						const itemKey = `${at}:${item.label}`;
						const body = (
							<View key={itemKey} className="min-w-0 shrink gap-1">
								<Text className="text-body-sm font-medium text-ink">
									{item.label}
								</Text>
								{item.description ? (
									<Text className="text-body-sm text-ink-muted">
										{item.description}
									</Text>
								) : null}
							</View>
						);
						return prompt === undefined ? (
							<View key={itemKey} className="gap-1 px-2 py-1">
								<Text className="text-meta text-ink-muted">
									{t("mobile.inline_reply.desktop")} · {item.target}
								</Text>
								{body}
							</View>
						) : (
							<Pressable
								key={itemKey}
								accessibilityRole="button"
								accessibilityHint={t("mobile.inline_reply.staged")}
								accessibilityState={{ disabled }}
								disabled={disabled}
								onPress={() =>
									replies.open({ key, kind: "prompt", prompt, index: at })
								}
								style={target}
								className="flex-row items-center gap-2 rounded-sm border border-border-control bg-canvas px-3 py-2 active:bg-row-hover web:focus-visible:border-accent"
							>
								{body}
								<Pencil color={accent} size={16} aria-hidden />
							</Pressable>
						);
					})}
				</View>
			) : (
				<>
					{card.fields.map((field) => {
						const value = answer(field, values);
						const single = field.kind === "single";
						return (
							<View key={field.id} className="gap-1.5">
								<View className="flex-row flex-wrap items-baseline gap-x-2">
									<Text className="shrink text-body-sm font-medium text-ink">
										{field.label}
									</Text>
									<Text className="text-meta text-ink-muted">
										{field.kind === "text"
											? t("mobile.inline_reply.optional")
											: single
												? t("mobile.inline_reply.single")
												: t("mobile.inline_reply.multi")}
									</Text>
								</View>
								{field.kind === "text" ? (
									<Pressable
										accessibilityRole="button"
										accessibilityState={{ disabled }}
										disabled={disabled}
										accessibilityLabel={`${value ? t("mobile.inline_reply.edit_text") : t("mobile.inline_reply.add_text")}: ${field.label}${value ? `, ${value}` : ""}`}
										onPress={() => replies.open({ key, kind: "field", field })}
										style={target}
										className="flex-row items-center gap-2 rounded-sm bg-sunken px-3 py-2 active:bg-row-hover"
									>
										<Text className="flex-1 text-body-sm text-ink-muted">
											{value ||
												field.placeholder ||
												t("mobile.inline_reply.add_text")}
										</Text>
										<Pencil color={accent} size={16} aria-hidden />
									</Pressable>
								) : (
									<View className="flex-row flex-wrap gap-1.5">
										{field.options.map((option) => {
											const checked =
												typeof value === "string"
													? value === option
													: value.includes(option);
											return (
												<Pressable
													key={option}
													accessibilityRole={single ? "radio" : "checkbox"}
													accessibilityLabel={`${field.label}: ${option}`}
													accessibilityState={{ checked, disabled }}
													aria-checked={checked}
													disabled={disabled}
													onPress={() => replies.choose(key, field, option)}
													style={target}
													className={`max-w-full flex-row items-center justify-center gap-1 rounded-sm border px-2.5 py-1.5 active:bg-row-hover web:focus-visible:border-accent ${checked ? "border-accent bg-accent-wash" : "border-border-control bg-canvas"}`}
												>
													{checked ? (
														<Check color={accent} size={16} aria-hidden />
													) : null}
													<Text
														className={
															checked
																? "shrink text-body-sm font-medium text-accent"
																: "shrink text-body-sm text-ink"
														}
													>
														{option}
													</Text>
												</Pressable>
											);
										})}
									</View>
								)}
							</View>
						);
					})}
					<Pressable
						accessibilityRole="button"
						accessibilityHint={t("mobile.inline_reply.staged")}
						accessibilityState={{ disabled: disabled || !canReview }}
						disabled={disabled || !canReview}
						onPress={() => replies.open({ key, kind: "review" })}
						style={target}
						className={`rounded-sm justify-center px-3 py-1.5 ${disabled || !canReview ? "bg-sunken" : "bg-accent-wash active:bg-row-hover"}`}
					>
						<Text
							className={
								disabled || !canReview
									? "text-center text-body-sm font-medium text-ink-muted"
									: "text-center text-body-sm font-medium text-accent"
							}
						>
							{t("mobile.inline_reply.review")}
						</Text>
					</Pressable>
				</>
			)}
			{replies.blocked ? (
				<Text className="text-meta text-ink-muted">
					{t("mobile.inline_reply.blocked")}
				</Text>
			) : null}
		</View>
	);
}

/** One measured line in the existing dock. Jump through the list's reveal
 * mechanism, including folded and offscreen messages, never another sheet. */
export function InlineReplyBar({
	replies,
	busy,
}: {
	replies: InlineReplies;
	busy: boolean;
}) {
	const ink = useTokenColor("ink-muted");
	const { editor, count, activeKey } = replies;
	if (replies.blocked || (!editor && !count)) return null;
	// Stepping can now reopen a parked literal. Don't replace the composer
	// under a recording, a pending send or an attachment operation.
	const locked = busy && !editor;
	const title = editor
		? activeKey
			? t("mobile.inline_reply.reviewing", { title: editor.title })
			: editor.title
		: t("mobile.inline_reply.pending", { count });
	return (
		<View className="flex-row items-center gap-1 rounded-sm bg-surface">
			{editor && !activeKey ? (
				<Text
					accessibilityLiveRegion="polite"
					numberOfLines={1}
					className="flex-1 px-2 text-body-sm font-medium text-ink"
				>
					{title}
				</Text>
			) : (
				<Pressable
					accessibilityRole="button"
					accessibilityLabel={title}
					accessibilityState={{ disabled: locked }}
					disabled={locked}
					style={target}
					onPress={() =>
						activeKey ? replies.jump(activeKey) : replies.step(-1)
					}
					className="min-w-0 flex-1 justify-center rounded-sm px-2 active:bg-row-hover"
				>
					<Text
						accessibilityLiveRegion="polite"
						numberOfLines={1}
						className="text-body-sm font-medium text-ink"
					>
						{title}
					</Text>
				</Pressable>
			)}
			{editor ? (
				<Pressable
					accessibilityRole="button"
					accessibilityLabel={t("mobile.inline_reply.close")}
					accessibilityState={{ disabled: busy }}
					disabled={busy}
					onPress={() => replies.open()}
					style={target}
					className={quietButton}
				>
					<X color={ink} size={20} aria-hidden />
				</Pressable>
			) : count > 1 ? (
				<>
					<Pressable
						accessibilityRole="button"
						accessibilityLabel={t("mobile.inline_reply.previous")}
						accessibilityState={{ disabled: locked }}
						disabled={locked}
						onPress={() => replies.step(-1)}
						style={target}
						className={quietButton}
					>
						<ChevronUp color={ink} size={20} aria-hidden />
					</Pressable>
					<Pressable
						accessibilityRole="button"
						accessibilityLabel={t("mobile.inline_reply.next")}
						accessibilityState={{ disabled: locked }}
						disabled={locked}
						onPress={() => replies.step(1)}
						style={target}
						className={quietButton}
					>
						<ChevronDown color={ink} size={20} aria-hidden />
					</Pressable>
				</>
			) : null}
		</View>
	);
}
