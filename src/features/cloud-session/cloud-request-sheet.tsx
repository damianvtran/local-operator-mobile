import { type ReactNode, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import {
	availableActions,
	type RequestItem,
	type RequestSet,
} from "@/connection/cloud-requests";
import { askStateReading } from "@/features/session/ask-state";
import { askStateWords } from "@/features/session/components/ask-answer-parts";
import { t } from "@/i18n";
import { CONTROL, cloudReviewId, SURFACE } from "@/ui/a11y";
import { Button } from "@/ui/components/button";
import { Sheet } from "@/ui/components/sheet";
import { CloudRequestForm } from "./cloud-request-form";
import type { CloudRequests, RequestView } from "./cloud-requests";

function feedback({ outcome }: RequestView) {
	const result = outcome?.result;
	if (!result) return null;
	if (typeof result === "string") return t(`mobile.cloud_requests.${result}`);
	if (result.status === "accepted") return t("mobile.cloud_requests.accepted");
	switch (result.action) {
		case "deny":
			return t("mobile.cloud_requests.denied");
		case "ask_dismiss":
			return t("mobile.asks.state.dismissed");
		case "ask_decline":
			return t("mobile.asks.state.declined");
		default:
			return t(
				result.delivered
					? "mobile.cloud_requests.delivered"
					: "mobile.cloud_requests.recorded",
			);
	}
}
function stateLabel(item: RequestItem) {
	if (item.ask)
		return askStateWords(
			askStateReading(item.ask, { now: Date.now(), answeredHere: true }),
			item.state,
		);
	switch (item.state) {
		case "pending":
			return t(
				item.kind === "approval"
					? "mobile.cloud_requests.permission"
					: "mobile.asks.state.open",
			);
		case "denied":
			return t("mobile.cloud_requests.denied");
		case "expired":
			return t("mobile.asks.state.expired");
		default:
			return t("mobile.asks.state.unknown", { status: item.state });
	}
}
function RequestRow({
	item,
	set,
	requests,
}: {
	item: RequestItem;
	set: RequestSet;
	requests: CloudRequests;
}) {
	const [expanded, show] = useState(false);
	const { ask, gate, typed } = item;
	const live = requests.canReview(item);
	const actions = requests.retainForm(item) ? availableActions(set, item) : [];
	const question = ask?.questions[0]?.question;
	const label =
		gate?.title ||
		question ||
		typed?.operation ||
		t("mobile.cloud_requests.title");
	const status = stateLabel(item);
	const showQuestion =
		actions.includes("ask_respond") || actions.includes("ask_revise");
	const needsDetail =
		!item.detail_complete && set.availability === "live" && live;
	const showOriginal =
		item.detail_complete &&
		((item.state === "pending" && item.kind === "approval") ||
			(!actions.length &&
				live &&
				(item.state === "open" || item.state === "pending")));
	return (
		<View className="gap-2 border-t border-hairline py-3">
			<Text className="text-body-sm font-medium text-ink-dim">
				{status}
				{ask?.urgent ? ` ${t("mobile.asks.urgent")}` : null}
			</Text>
			{!expanded || !showQuestion ? (
				<Text
					className="text-body font-semibold text-ink"
					accessibilityRole="header"
				>
					{label}
				</Text>
			) : null}
			{item.origin !== "self" ? (
				<Text className="text-body-sm text-ink-dim">
					{t("mobile.cloud_requests.origin", { origin: item.origin })}
				</Text>
			) : null}
			<Button
				variant="quiet"
				label={t(
					expanded
						? "mobile.session.user_message.show_less"
						: "mobile.computers.show_details",
				)}
				expanded={expanded}
				accessibilityLabel={`${label}. ${status}. ${t(expanded ? "mobile.session.user_message.show_less" : "mobile.computers.show_details")}`}
				testID={cloudReviewId(item.id)}
				onPress={() => show(!expanded)}
			/>
			{expanded ? (
				<>
					{gate && !actions.includes("ask_answer") ? (
						<Text className="text-body text-ink" selectable>
							{gate.detail}
						</Text>
					) : null}
					{gate && gate.question_total > 1 ? (
						<Text className="text-body-sm text-ink-dim">
							{gate.question_index + 1}/{gate.question_total}
						</Text>
					) : null}
					{typeof gate?.bridge_notice === "string" &&
					gate.bridge_notice &&
					!gate.detail.includes(gate.bridge_notice) ? (
						<Text className="text-body-sm text-ink">{gate.bridge_notice}</Text>
					) : null}
					{!gate?.bridge_notice &&
					(gate?.bridge_latched === true || gate?.taint_raised === true) ? (
						<Text className="text-body-sm text-ink">
							{t("mobile.cloud_requests.bridge")}
						</Text>
					) : null}
					{item.disclosure
						? ["operation", "target", "cwd", "command", "scope"].map((key) => {
								const text = item.disclosure?.[key];
								return typeof text === "string" && text ? (
									<Text
										key={key}
										className="font-mono text-mono-sm text-ink"
										selectable
									>
										{text}
									</Text>
								) : null;
							})
						: null}
					{ask &&
					!actions.includes("ask_respond") &&
					!actions.includes("ask_revise")
						? ask.questions.slice(1).map((q) => (
								<Text key={q.id} className="text-body text-ink">
									{q.question}
								</Text>
							))
						: null}
					{needsDetail ? (
						<Button
							testID={CONTROL.cloudDetail}
							variant="outline"
							label={t("mobile.cloud_requests.load")}
							onPress={() => void requests.detail(item)}
						/>
					) : null}
					{showOriginal ? (
						<Text className="text-body-sm text-ink-dim">
							{t(
								item.kind === "approval"
									? "mobile.cloud_requests.approval"
									: "mobile.cloud_requests.unsupported",
							)}
						</Text>
					) : null}
					{actions.length ? (
						<CloudRequestForm
							item={item}
							actions={actions}
							disabled={!live}
							onSend={(decision) => void requests.submit(item, decision)}
						/>
					) : null}
				</>
			) : null}
		</View>
	);
}

/** Only user gestures open a sheet. The compact entry advertises counts,
 * never agent-supplied prose; a receipt never counts as an outstanding ask. */
export function CloudRequestSheet({
	requests,
	fallback = null,
}: {
	requests: CloudRequests;
	fallback?: ReactNode;
}) {
	const view = useSyncExternalStore(
		requests.subscribe,
		requests.snapshot,
		requests.snapshot,
	);
	const { set, phase } = view;
	const [open, setOpen] = useState(false);
	const last = feedback(view);
	const pending =
		view.unresolved &&
		view.unresolved.attempt.attempt_id !== view.outcome?.attempt.attempt_id
			? feedback({ ...view, outcome: view.unresolved })
			: null;
	const message = [last, pending].filter(Boolean).join("\n");
	if (!set || (!open && !message && !set.items.length && fallback))
		return fallback;
	const waiting =
		set.pending_count !== null && set.asks_open !== null
			? set.pending_count + set.asks_open
			: null;
	if (
		!open &&
		!set.items.length &&
		!waiting &&
		!message &&
		set.complete &&
		phase === "current"
	)
		return fallback;
	const title = t("mobile.cloud_requests.title");
	const count =
		waiting === null
			? title
			: t("mobile.cloud_requests.waiting", { count: String(waiting) });
	const summary =
		waiting === 0
			? title
			: set.items.some((i) => i.kind === "approval" && i.state === "pending")
				? `${t("mobile.cloud_requests.permission")} · ${count}`
				: count;
	const updating = phase === "updating";
	const partial = phase === "stale" || !set.complete;
	return (
		<View>
			<Button
				label={summary}
				variant="outline"
				expanded={open}
				testID={CONTROL.cloudRequests}
				onPress={() => setOpen(true)}
			/>
			<Sheet
				visible={open}
				onClose={() => {
					setOpen(false);
					requests.dismissReceipt();
				}}
				title={title}
				testID={SURFACE.cloudRequestSheet}
				focusTitle
				returnFocusTestID={CONTROL.cloudRequests}
				detent="full"
				pinned={
					<View className="gap-1 px-4 py-2">
						{message ? (
							<Text
								className="text-body-sm font-medium text-ink"
								accessibilityLiveRegion="polite"
								accessibilityRole="alert"
								testID={SURFACE.cloudRequestResult}
							>
								{message}
							</Text>
						) : null}
						<Button
							variant="quiet"
							testID={CONTROL.cloudRefresh}
							label={t("mobile.computers.refresh")}
							loading={updating}
							disabled={updating || !requests.canRefresh}
							onPress={() => void requests.refresh()}
						/>
					</View>
				}
			>
				<View className="gap-2 px-4 pb-4">
					{set.availability === "live" && waiting !== 0 ? (
						<Text className="text-body-sm text-ink-dim">
							{t("mobile.cloud_requests.cost")}
						</Text>
					) : null}
					{set.availability !== "live" ? (
						<Text className="text-body-sm text-ink">
							{t(
								set.availability === "sleeping"
									? "mobile.cloud_session.sleeping.label"
									: "mobile.cloud_requests.unsupported",
							)}
						</Text>
					) : null}
					{partial ? (
						<Text className="text-body-sm text-ink">
							{t("mobile.cloud_requests.partial")}
						</Text>
					) : null}

					{open
						? set.items.map((item) => (
								<RequestRow
									key={JSON.stringify([
										set.generation,
										set.trust_revision,
										item.id,
										item.revision,
										item.origin,
										item.kind,
										item.gate?.request_id,
										item.gate?.question_index,
										item.ask?.ask_id,
										item.binding,
										// Even a lost acknowledgment for a still-open row requires
										// reopening it and reviewing a new, empty form.
										requests.reviewFor(item.id),
									])}
									requests={requests}
									set={set}
									item={item}
								/>
							))
						: null}
				</View>
			</Sheet>
		</View>
	);
}
