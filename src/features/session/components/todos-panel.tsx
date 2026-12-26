// biome-ignore-all lint/suspicious/noArrayIndexKey: every list in this file is regenerated from the same source on each render (a parsed string, a diff, a todo phase), so position IS the identity — the case React's own key docs exempt. A content-derived key would be recomputed every frame to produce the same value.
import {
	memo,
	type ReactNode,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	ActivityIndicator,
	Animated,
	Pressable,
	ScrollView,
	Text,
	View,
} from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import type { TodoItem } from "@/contracts";
import { useLocaleFrame } from "@/features/auth/connection-provider";
import type { InlinePlan } from "@/features/session/components/use-inline-todos";
import { todoPreview } from "@/features/session/inline-todos";
import {
	IMPLICIT_PHASE,
	type TodoProjection,
} from "@/features/session/projection";
import { t } from "@/i18n";
import { CONTROL, ROLE, SURFACE, state, todosRowId } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { TOUCH_FLOOR } from "@/ui/layout";
import { cx } from "@/ui/variants";

/** Only opacity changes, never row dimensions. A semantic revision (not a
 * freshly decoded wire object) owns each reveal. The enclosing list reveals
 * the initial batch once; only later entrants and changed rows fade again. */
function Reveal({
	revision,
	children,
}: {
	revision: string | null;
	children: ReactNode;
}) {
	const opacity = useRef<Animated.Value | null>(null);
	if (!opacity.current && Animated?.Value)
		opacity.current = new Animated.Value(revision === null ? 1 : 0.4);
	useLayoutEffect(() => {
		const value = opacity.current;
		if (!value) return;
		if (revision === null) {
			value.setValue(1);
			return;
		}
		value.setValue(0.4);
		const animation = Animated.timing(value, {
			toValue: 1,
			duration: 200,
			useNativeDriver: true,
		});
		animation.start();
		return () => animation.stop();
	}, [revision]);
	return opacity.current ? (
		<Animated.View style={{ opacity: opacity.current }}>
			{children}
		</Animated.View>
	) : (
		<View>{children}</View>
	);
}

function Ring({ fraction, color }: { fraction: number; color: string }) {
	const length = 2 * Math.PI * 6;
	return (
		<Svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden>
			<Circle
				cx={8}
				cy={8}
				r={6}
				stroke={color}
				strokeWidth={2}
				opacity={0.3}
			/>
			<Circle
				cx={8}
				cy={8}
				r={6}
				stroke={color}
				strokeWidth={2}
				strokeDasharray={[length * fraction, length]}
				transform="rotate(-90 8 8)"
			/>
		</Svg>
	);
}

function Step({
	item,
	focus,
	plan,
	initial,
}: {
	item: TodoItem;
	focus: boolean;
	plan: InlinePlan;
	initial: boolean;
}) {
	const { status, text, reason } = item;
	const color = useTokenColor(status === "blocked" ? "warning" : "ink-muted");
	const spinning = focus && plan.running;
	// On a legacy relay the first pending wheel is a reading cue, not a claim
	// that the operator selected that item for execution.
	const [expanded, setExpanded] = useState(false);
	const label = status === "blocked" && reason ? `${text} — ${reason}` : text;
	const stepState =
		focus && !plan.running
			? "paused"
			: spinning && item.active
				? "running"
				: status;
	const revision = `${stepState}:${spinning}:${reason}`;
	const first = useRef(initial ? revision : null);
	const changed = first.current !== revision;
	useLayoutEffect(() => {
		if (changed) first.current = null;
	}, [changed]);
	return (
		<Reveal
			revision={plan.live && !plan.reduceMotion && changed ? revision : null}
		>
			<Pressable
				onPress={() => {
					plan.markResize();
					setExpanded((value) => !value);
				}}
				accessibilityRole={ROLE.button}
				accessibilityState={state({ expanded })}
				accessibilityLabel={`${t("mobile.session.todos.status", { status: stepState })}. ${label}`}
				style={{ minHeight: TOUCH_FLOOR }}
				className="flex-row items-center gap-2 py-2 active:bg-row-hover web:focus-visible:outline-accent"
			>
				<View
					className="h-5 w-5 shrink-0 items-center justify-center"
					aria-hidden
				>
					{spinning ? (
						plan.reduceMotion ? (
							<Ring fraction={0.75} color={color} />
						) : (
							<ActivityIndicator
								size="small"
								color={color}
								style={{ transform: [{ scale: 0.8 }] }}
							/>
						)
					) : (
						<Svg
							width={16}
							height={16}
							viewBox="0 0 16 16"
							fill="none"
							stroke={color}
							strokeWidth={1.5}
							strokeLinecap="round"
							strokeLinejoin="round"
						>
							{focus ? (
								<Path d="M6 4v8m4-8v8" strokeWidth={2.5} />
							) : (
								<Circle cx={8} cy={8} r={6.25} />
							)}
							{status === "done" ? (
								<Path d="m5 8 2 2 4-4" />
							) : status === "blocked" ? (
								<Path d="M8 5v3m0 2.5v.1" />
							) : status === "dropped" ? (
								<Path d="M5 8h6" />
							) : null}
						</Svg>
					)}
				</View>
				<Text
					numberOfLines={expanded ? undefined : 1}
					ellipsizeMode="tail"
					className={cx(
						"min-w-0 flex-1 text-body-sm",
						status === "done" || status === "dropped"
							? "text-ink-muted"
							: "text-ink",
						status === "dropped" && "line-through",
					)}
				>
					{label}
				</Text>
			</Pressable>
		</Reveal>
	);
}

/** No inner scroller and no composer chrome: even an expanded list is measured
 * and scrolled with its message. The static ring and work are sibling buttons. */
export const InlineTodos = memo(function InlineTodos({
	plan,
	children,
}: {
	plan: InlinePlan;
	children?: ReactNode;
}) {
	/* t() here and in Step rows below reads the live catalogue without
	 * subscribing: the locale frame repaints this memoised strip and its steps. */
	useLocaleFrame();
	const { live, phases, open, reduceMotion, toggle } = plan;
	const { focus, keep, closed, total, hidden } = useMemo(
		() => todoPreview(phases, live),
		[phases, live],
	);
	const progress = t("mobile.session.todos.progress", { closed, total });
	const color = useTokenColor("ink-muted");
	const initial = useRef(true);
	useLayoutEffect(() => {
		initial.current = false;
	}, []);
	const preview = live && !open;
	const control = {
		onPress: () => {
			plan.markResize();
			toggle();
		},
		accessibilityRole: ROLE.button,
		accessibilityState: state({ expanded: open }),
		style: { minHeight: TOUCH_FLOOR },
	};
	return (
		<>
			{!live ? (
				<View className="flex-row flex-wrap items-start">
					{children ? (
						<View className="min-w-0 max-w-full shrink">{children}</View>
					) : null}
					<Pressable
						{...control}
						accessibilityLabel={progress}
						className="max-w-full flex-row items-center gap-1.5 px-4 py-2 active:bg-row-hover web:focus-visible:outline-accent"
					>
						<Ring fraction={closed / total} color={color} />
						<Text className="min-w-0 shrink text-meta text-ink-muted">
							{progress}
						</Text>
					</Pressable>
				</View>
			) : null}
			{live || open ? (
				<Reveal revision={reduceMotion ? null : "enter"}>
					<View className="mx-4 my-1 rounded-xl border border-hairline px-3 py-1.5">
						{phases.map((phase, index) => {
							if (!phase.items.some((item) => !preview || keep.has(item)))
								return null;
							return (
								<View key={`${index}:${phase.name}`}>
									{phase.name !== IMPLICIT_PHASE ? (
										<Text
											numberOfLines={preview ? 1 : undefined}
											className="pt-1 text-meta font-medium text-ink-muted"
										>
											{phase.name}
										</Text>
									) : null}
									{/* Use the original position (including hidden siblings), not the
						    preview index: add can repeat a title after it closes. */}
									{phase.items.map((item, i) =>
										preview && !keep.has(item) ? null : (
											<Step
												key={`${i}:${item.text}`}
												item={item}
												plan={plan}
												focus={focus.has(item)}
												initial={initial.current}
											/>
										),
									)}
								</View>
							);
						})}
						{live && hidden > 0 ? (
							<Pressable
								{...control}
								className="justify-center active:bg-row-hover web:focus-visible:outline-accent"
							>
								<Text className="text-meta font-medium text-ink-muted">
									{open
										? t("mobile.session.user_message.show_less")
										: t("mobile.session.todos.more", { count: hidden })}
								</Text>
							</Pressable>
						) : null}
					</View>
				</Reveal>
			) : null}
		</>
	);
});

/**
 * Todos (`docs/design/components.md` § 16).
 *
 * **Closed by default**, because an auto-expanded list pushed the conversation off
 * a phone screen — the panel's job is to be countable at a glance and readable on
 * request, not to compete with the transcript. The caller owns `open` for that
 * reason: the space has to be budgeted at the column level, where it can see the
 * composer, and a component that decided for itself could not be held shut.
 *
 * **Held-shut dimming is applied per part, never to the header.** `opacity`
 * composites the whole subtree, so a blanket dim also dims a failure count that
 * must stay legible in exactly the state that dims it (measured 3.30:1 dimmed
 * against 7.08:1 undimmed). The dim here is therefore on the decorative label and
 * the chevron only; the counts keep full ink.
 */
export type TodosPanelProps = {
	todos: TodoProjection;
	/** Closed by default; the caller owns the open state so it can hold it shut. */
	open: boolean;
	onToggle: () => void;
	/** Held shut while a decision is pending: the body does not render. */
	heldShut: boolean;
	/** Short landscape: the body is no longer its own scroller (the secondary region
	 *  owns the one scroll), but stays a ScrollView so the tree keeps its shape. */
	compact?: boolean;
	testID: string;
};

export const TodosPanel = ({
	todos,
	open,
	onToggle,
	heldShut,
	compact = false,
	testID,
}: TodosPanelProps) => {
	// Nothing to say. An empty header would claim a list the session does not have.
	if (todos.empty) return null;
	const expanded = open && !heldShut;

	return (
		<View className="border-t border-hairline" testID={testID}>
			<Pressable
				accessibilityRole={ROLE.button}
				accessibilityLabel={`Tasks, ${todos.done} of ${todos.total} done`}
				accessibilityState={state({ expanded, disabled: heldShut })}
				onPress={onToggle}
				testID={CONTROL.todosDisclosure}
			>
				<View className="min-h-11 flex-row items-center gap-2 px-4 py-2">
					<Text
						className={cx(
							"text-mono-sm text-ink-dim",
							heldShut && "opacity-60",
						)}
					>
						tasks
					</Text>
					{/* The counts are the header's information, so they are NOT dimmed. */}
					<Text className="text-mono-sm text-ink-muted">
						{todos.done}/{todos.total}
					</Text>
					<View className="flex-1" />
					<Text
						className={cx(
							"text-mono-sm text-ink-dim",
							heldShut && "opacity-60",
						)}
						aria-hidden
					>
						{expanded ? "▾" : "▸"}
					</Text>
				</View>
			</Pressable>
			{expanded ? (
				// Capped and internally scrollable: the panel must never be able to push
				// the composer off screen (the v1 rule in F-6.3).
				<ScrollView
					className={compact ? undefined : "max-h-64"}
					scrollEnabled={!compact}
					testID={SURFACE.todosBody}
				>
					{todos.phases.map((phase) => (
						<View key={phase.name} className="pb-1">
							{/* A phase named exactly `Todos` is the TUI's implicit carrier and
							 * renders headerless, so the two surfaces agree about the same
							 * list. Any other name is a real phase and gets its header. */}
							{phase.headerless ? null : (
								<Text className="px-4 pt-1 pb-0.5 text-meta text-ink-dim">
									{phase.name}
								</Text>
							)}
							{phase.rows.map((row, index) => (
								<View
									key={`${phase.name}-${index}`}
									className="min-h-8 flex-row items-start gap-2 px-4 py-1"
									testID={todosRowId(index)}
								>
									<Text
										className={cx("w-4 text-mono-sm", row.inkClass)}
										aria-hidden
									>
										{row.glyph}
									</Text>
									<View className="min-w-0 flex-1">
										<Text
											className={cx(
												"text-body-sm",
												row.status === "done" || row.status === "dropped"
													? "text-ink-dim"
													: row.status === "blocked"
														? "text-ink-muted"
														: "text-ink",
												row.struck && "line-through",
											)}
										>
											{row.text}
										</Text>
										{/* A blocked item carries the reason it is blocked: without it the
										    `~` glyph is a state with no explanation. */}
										{row.status === "blocked" && row.reason ? (
											<Text className="text-meta text-warning">
												{row.reason}
											</Text>
										) : null}
									</View>
								</View>
							))}
						</View>
					))}
				</ScrollView>
			) : null}
		</View>
	);
};
