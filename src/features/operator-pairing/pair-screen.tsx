import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	AccessibilityInfo,
	BackHandler,
	Platform,
	Text,
	type TextStyle,
	View,
} from "react-native";
import { leaveScreen } from "@/features/auth/leave-screen";
import { NATIVE_MONO_FAMILY } from "@/features/session/mono-face";
import { type NoParamKey, t } from "@/i18n";
import { CONTROL, LIVE_REGION, ROLE, SURFACE } from "@/ui/a11y";
import { Alert } from "@/ui/components/alert";
import { BackButton } from "@/ui/components/back-button";
import { Button } from "@/ui/components/button";
import { Heading } from "@/ui/components/heading";
import { Screen } from "@/ui/components/screen";
import { LTR_WRITING } from "@/ui/direction";
import { stepAnnouncementText } from "./announcement";
import type { AuthorityReason } from "./authority";
import { formatCountdown, minuteBucket, NOT_SEEN_HINT_MS } from "./pair-flow";
import { groupSas } from "./sas";
import {
	type PairingEndedReason,
	type PairingScreenState,
	useOperatorPairing,
} from "./use-operator-pairing";

const SIMPLE_STATUS_COPY: Partial<
	Record<PairingScreenState["kind"], NoParamKey>
> = {
	hydrating: "mobile.operator_pairing.hydrating",
	checking: "mobile.operator_pairing.checking",
	filing: "mobile.operator_pairing.filing",
	unpaired: "mobile.operator_pairing.unpaired_status",
};

const ENDED_COPY: Record<PairingEndedReason, NoParamKey> = {
	denied: "mobile.operator_pairing.denied",
	expired: "mobile.operator_pairing.expired",
	withdrawn: "mobile.operator_pairing.withdrawn",
	strikes: "mobile.operator_pairing.strikes_exhausted",
};

/* `font-mono` loses the cascade to `text-display`/`text-meta` on web, and native
 * uniwind does not resolve CSS font stacks — set the bundled mono family inline
 * on both targets (`mono-face.ts` records why the native family name differs). */
const MONO_FACE: TextStyle = {
	fontFamily:
		Platform.OS === "web" ? "'JetBrains Mono', monospace" : NATIVE_MONO_FAMILY,
};

/* Visually hidden, never `display: none` (which TalkBack/VoiceOver ignore): the
 * one live region stays mounted for the screen's whole life while its text
 * changes, because a node that mounts already holding text is often unspoken. */
const HIDDEN_LIVE_STYLE: TextStyle = {
	position: "absolute",
	width: 1,
	height: 1,
	opacity: 0,
	overflow: "hidden",
};

export default function OperatorPairScreen({
	origin,
}: {
	origin?: "approval";
}) {
	const router = useRouter();
	const pairing = useOperatorPairing();
	const { state } = pairing;
	const leave = useCallback(() => leaveScreen(router), [router]);

	useFocusEffect(
		useCallback(() => {
			const subscription = BackHandler.addEventListener(
				"hardwareBackPress",
				() => {
					leave();
					return true;
				},
			);
			return () => subscription.remove();
		}, [leave]),
	);

	const ticking =
		state.kind === "waiting" ||
		(state.kind === "rate-limited" && state.until !== null);
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!ticking) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [ticking]);

	/* D7: `unavailable` sends the user across the room to Settings → Phone access;
	 * re-check on a 5s cadence so returning to the phone continues without a tap.
	 * Keyed on `state.kind` (not the state object) so each poll's fresh state object
	 * never resets the interval timer. */
	useEffect(() => {
		if (state.kind !== "unavailable") return;
		const timer = setInterval(() => {
			void pairing.start();
		}, 5000);
		return () => clearInterval(timer);
	}, [state.kind, pairing.start]);

	/* Rate-limit speech is pinned to the minute bucket (`minuteBucket`), so the
	 * string in the persistent live region changes at most once per minute and
	 * once more when Try again unlocks — never on a per-second tick. */
	const rateLeft =
		state.kind === "rate-limited" && state.until !== null
			? (state.until - now) / 1000
			: 0;
	const rateBucket =
		state.kind === "rate-limited" && state.until !== null
			? minuteBucket(rateLeft)
			: -1;
	const [rateSaid, setRateSaid] = useState({ bucket: -1, text: "" });
	if (rateBucket !== rateSaid.bucket) {
		setRateSaid({
			bucket: rateBucket,
			text:
				rateBucket < 0
					? ""
					: rateBucket === 0
						? t("mobile.operator_pairing.rate_limited_over")
						: t("mobile.operator_pairing.rate_limited", {
								countdown: formatCountdown(rateLeft),
							}),
		});
	}

	const stepAnnouncement = stepAnnouncementText(state, rateSaid.text);
	/* A cancel note changes nothing else on screen, so give it priority in both
	 * the Android live region and the iOS spoken bridge. */
	const announcement = pairing.cancelNote || stepAnnouncement;
	const lastSpokenRef = useRef<string | null>(null);
	useEffect(() => {
		if (Platform.OS !== "ios" || announcement === "") return;
		if (lastSpokenRef.current === announcement) return;
		lastSpokenRef.current = announcement;
		AccessibilityInfo.announceForAccessibility(announcement);
	}, [announcement]);

	const simpleCopy = SIMPLE_STATUS_COPY[state.kind];

	return (
		<Screen
			title={
				state.kind === "ready"
					? t("mobile.operator_pairing.ready_title")
					: t("mobile.operator_pairing.title")
			}
			headerLeading={<BackButton onPress={leave} testID={CONTROL.pairBack} />}
			testID={SURFACE.pairScreen}
		>
			<View className="gap-4 pb-6">
				<Text
					style={HIDDEN_LIVE_STYLE}
					accessibilityLiveRegion={LIVE_REGION.polite}
					testID={SURFACE.pairLive}
				>
					{announcement}
				</Text>
				{state.kind === "hydrating" || simpleCopy ? (
					<Text className="text-body-sm text-ink" testID={SURFACE.pairStatus}>
						{t(simpleCopy ?? "mobile.operator_pairing.hydrating")}
					</Text>
				) : null}

				{state.kind === "unpaired" ? (
					<>
						<Text className="text-body-sm text-ink-muted">
							{t("mobile.operator_pairing.intro")}
						</Text>
						<Button
							label={t("mobile.operator_pairing.pair_phone")}
							onPress={() => void pairing.start()}
							testID={CONTROL.pairStart}
						/>
					</>
				) : null}

				{state.kind === "unavailable" ? (
					<>
						<Text className="text-body-sm text-ink" testID={SURFACE.pairStatus}>
							{t("mobile.operator_pairing.unavailable_body")}
						</Text>
						<Text className="text-body-sm text-ink-muted">
							{t("mobile.operator_pairing.unavailable_waiting")}
						</Text>
						<Button
							label={t("mobile.operator_pairing.retry")}
							onPress={() => void pairing.start()}
							variant="outline"
							testID={CONTROL.pairRetry}
						/>
					</>
				) : null}

				{state.kind === "computer-unsupported" ? (
					<>
						<Text className="text-body-sm text-ink" testID={SURFACE.pairStatus}>
							{t("mobile.operator_pairing.computer_unsupported")}
						</Text>
						<Button
							label={t("mobile.operator_pairing.retry")}
							onPress={() => void pairing.start()}
							variant="outline"
							testID={CONTROL.pairRetry}
						/>
					</>
				) : null}

				{state.kind === "unsupported" ? (
					<>
						<Text className="text-body-sm text-ink" testID={SURFACE.pairStatus}>
							{t("mobile.operator_pairing.unsupported_status")}
						</Text>
						<Alert severity="warning">
							{t("mobile.operator_pairing.unsupported")}
						</Alert>
					</>
				) : null}

				{state.kind === "waiting" ? (
					<WaitingStep
						pending={state.pending}
						sas={state.sas}
						reason={state.reason}
						since={state.since}
						now={now}
						cancelNote={pairing.cancelNote}
						onCancel={() => void pairing.cancel(state.pending.requestId, false)}
					/>
				) : null}

				{state.kind === "ended" ? (
					<>
						<Text className="text-body-sm text-ink" testID={SURFACE.pairStatus}>
							{t(ENDED_COPY[state.why])}
						</Text>
						<Button
							label={t("mobile.operator_pairing.pair_again")}
							onPress={() => void pairing.start()}
							testID={CONTROL.pairStart}
						/>
					</>
				) : null}

				{state.kind === "busy-same" ? (
					<>
						<Text className="text-body-sm text-ink" testID={SURFACE.pairStatus}>
							{t("mobile.operator_pairing.busy_same")}
						</Text>
						{state.resumable ? (
							<Button
								label={t("mobile.operator_pairing.busy_resume")}
								onPress={() => void pairing.continueSaved()}
								testID={CONTROL.pairContinue}
							/>
						) : null}
						<Button
							label={t("mobile.operator_pairing.busy_cancel_earlier")}
							onPress={() => void pairing.cancelEarlier(state.requestId)}
							variant={state.resumable ? "outline" : "primary"}
							testID={CONTROL.pairCancelEarlier}
						/>
						{pairing.cancelNote ? (
							<Text className="text-body-sm text-danger">
								{pairing.cancelNote}
							</Text>
						) : null}
					</>
				) : null}

				{state.kind === "busy-other" ? (
					<>
						<Text className="text-body-sm text-ink" testID={SURFACE.pairStatus}>
							{t("mobile.operator_pairing.busy_other")}
						</Text>
						<Button
							label={t("mobile.operator_pairing.retry")}
							onPress={() => void pairing.start()}
							variant="outline"
							testID={CONTROL.pairRetry}
						/>
					</>
				) : null}

				{state.kind === "rate-limited" ? (
					<>
						<RateLimitedLine until={state.until} now={now} />
						<Button
							label={t("mobile.operator_pairing.retry")}
							onPress={() => void pairing.start()}
							variant="outline"
							disabled={state.until !== null && (state.until - now) / 1000 > 0}
							testID={CONTROL.pairRetry}
						/>
					</>
				) : null}

				{state.kind === "revoked" ? (
					<>
						<Text className="text-body-sm text-ink" testID={SURFACE.pairStatus}>
							{t("mobile.operator_pairing.revoked")}
						</Text>
						<Button
							label={t("mobile.operator_pairing.pair_again")}
							onPress={() => void pairing.start()}
							testID={CONTROL.pairStart}
						/>
					</>
				) : null}

				{state.kind === "ready" ? (
					<>
						<Heading
							level={2}
							className="text-heading text-ink"
							testID={SURFACE.pairStatus}
						>
							{t("mobile.operator_pairing.ready_status")}
						</Heading>
						<Text className="text-body-sm text-ink-muted">
							{t("mobile.operator_pairing.ready_detail", {
								name: state.name ?? t("mobile.operator_pairing.default_name"),
							})}
						</Text>
						{origin === "approval" ? (
							<Text className="text-body-sm text-ink">
								{t("mobile.operator_pairing.ready_next_step")}
							</Text>
						) : null}
						<Button
							label={t(
								origin === "approval"
									? "mobile.operator_pairing.back_to_request"
									: "mobile.operator_pairing.done",
							)}
							onPress={leave}
							variant="primary"
							testID={CONTROL.pairDone}
						/>
					</>
				) : null}

				{state.kind === "authority-not-ready" ? (
					<AuthorityNotReadyStep
						reason={state.reason}
						checking={pairing.checking}
						onCheckStatus={() => void pairing.checkStatus()}
						onPairAgain={() => void pairing.start()}
					/>
				) : null}

				{state.kind === "error" ? (
					<>
						<Alert severity="error" testID={SURFACE.pairError}>
							{"key" in state.error ? t(state.error.key) : state.error.detail}
						</Alert>
						{state.code ? (
							<Text className="text-meta text-ink-muted" style={MONO_FACE}>
								{t("mobile.operator_pairing.error_code", { code: state.code })}
							</Text>
						) : null}
						<Button
							label={t("mobile.operator_pairing.retry")}
							onPress={() => void pairing.retry()}
							variant="outline"
							testID={CONTROL.pairRetry}
						/>
					</>
				) : null}
			</View>
		</Screen>
	);
}

function AuthorityNotReadyStep(input: {
	reason?: AuthorityReason;
	checking: boolean;
	onCheckStatus: () => void;
	onPairAgain: () => void;
}) {
	const detailKey: NoParamKey =
		input.reason === "expired"
			? "mobile.operator_pairing.authority_expired_detail"
			: input.reason === "scope"
				? "mobile.operator_pairing.authority_scope_detail"
				: input.reason === "not-yet-valid"
					? "mobile.operator_pairing.authority_clock_detail"
					: "mobile.operator_pairing.authority_detail";
	/* Re-pairing overwrites the saved cert with a fresh 90-day `approve`-scoped
	 * cert for the same hardware key — except for `authority` (the computer's
	 * Phone access switch is off) and `not-yet-valid` (clock skew), which only
	 * their real remedies and Check status resolve. */
	const showPairAgain =
		input.reason !== "authority" && input.reason !== "not-yet-valid";
	return (
		<>
			<Heading
				level={2}
				className="text-heading text-ink"
				testID={SURFACE.pairStatus}
			>
				{t("mobile.operator_pairing.authority_not_ready_status")}
			</Heading>
			<Text className="text-body-sm text-ink-muted">{t(detailKey)}</Text>
			{showPairAgain ? (
				<Button
					label={t("mobile.operator_pairing.pair_again")}
					onPress={input.onPairAgain}
					testID={CONTROL.pairStart}
				/>
			) : null}
			<Button
				label={t("mobile.operator_pairing.check_status")}
				onPress={input.onCheckStatus}
				loading={input.checking}
				variant="outline"
				testID={CONTROL.pairCheckStatus}
			/>
		</>
	);
}

function WaitingStep(input: {
	pending: { requestId: string; mode: "confirm" | "code"; expiresAt: number };
	sas: string;
	reason: string;
	since: number;
	now: number;
	cancelNote: string | null;
	onCancel: () => void;
}) {
	const confirming =
		input.reason === "signing" || input.reason === "admin_prompt_open";
	const remaining = input.pending.expiresAt
		? input.pending.expiresAt - input.now / 1000
		: 0;
	return (
		<>
			<Text className="text-heading text-ink" accessibilityRole={ROLE.header}>
				{t("mobile.operator_pairing.waiting_title")}
			</Text>
			<Text
				className="rounded-sm bg-sunken px-3 py-2 text-center text-display tracking-widest tabular-nums text-ink"
				style={{ ...LTR_WRITING, ...MONO_FACE }}
				accessibilityLabel={t("mobile.operator_pairing.sas_aria", {
					digits: input.sas.split("").join(" "),
				})}
				testID={SURFACE.pairSas}
			>
				{groupSas(input.sas)}
			</Text>
			{confirming ? (
				<Text className="text-body-sm text-ink" testID={SURFACE.pairStatus}>
					{t("mobile.operator_pairing.signing")}
				</Text>
			) : (
				<>
					{input.reason === "failed_retryable" ? (
						<Text className="text-body-sm text-danger">
							{t("mobile.operator_pairing.failed_retryable")}
						</Text>
					) : null}
					<Text className="text-body-sm text-ink" testID={SURFACE.pairStatus}>
						{input.pending.mode === "confirm"
							? t("mobile.operator_pairing.waiting_confirm_body")
							: t("mobile.operator_pairing.waiting_code_body")}
					</Text>
					<Text className="text-body-sm text-ink-muted">
						{t("mobile.operator_pairing.waiting_password")}
					</Text>
					{remaining > 0 ? (
						<Text
							className="text-meta tabular-nums text-ink-muted"
							accessibilityLiveRegion={LIVE_REGION.none}
						>
							{t("mobile.operator_pairing.waiting_expires", {
								countdown: formatCountdown(remaining),
							})}
						</Text>
					) : null}
					{input.now - input.since >= NOT_SEEN_HINT_MS ? (
						<Text className="text-meta text-ink-muted">
							{t("mobile.operator_pairing.waiting_not_seen")}
						</Text>
					) : null}
				</>
			)}
			{input.cancelNote ? (
				<Text className="text-body-sm text-danger">{input.cancelNote}</Text>
			) : null}
			<Button
				label={t("mobile.operator_pairing.cancel")}
				onPress={input.onCancel}
				variant="outline"
				testID={CONTROL.pairCancel}
			/>
		</>
	);
}

function RateLimitedLine(input: { until: number | null; now: number }) {
	const remaining =
		input.until === null ? null : (input.until - input.now) / 1000;
	const text =
		input.until === null
			? t("mobile.operator_pairing.rate_limited_later")
			: remaining !== null && remaining <= 0
				? t("mobile.operator_pairing.rate_limited_over")
				: t("mobile.operator_pairing.rate_limited", {
						countdown: formatCountdown(remaining ?? 0),
					});
	return (
		<Text
			className="text-body-sm tabular-nums text-ink"
			accessibilityLiveRegion={LIVE_REGION.none}
			testID={SURFACE.pairStatus}
		>
			{text}
		</Text>
	);
}
