import { lazy, Suspense, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { t } from "@/i18n";
import { CONTROL, SURFACE } from "@/ui/a11y";
import { BackButton } from "@/ui/components/back-button";
import { Button } from "@/ui/components/button";
import { Sheet } from "@/ui/components/sheet";

const Textarea = lazy(async () => ({
	default: (await import("@/ui/components/textarea")).Textarea,
}));

const SupportForm = lazy(() => import("./support-form"));
const Dialog = lazy(async () => ({
	default: (await import("@/ui/components/dialog")).Dialog,
}));

/** A report is neither a Community flag nor a message to a relay. Do not
 * persist drafts, pass context in a URL, or copy even one ID by default.
 * This component unmounts on dismissal or a change of viewer/target. */
export function ReportSheet({
	kind,
	details,
	onClose,
}: {
	kind: "person" | "message" | "assistant";
	details: string;
	onClose: () => void;
}) {
	const title = t(`mobile.safety.report.${kind}`);
	const [seed] = useState(`${title}\n`);
	const [draft, setDraft] = useState(seed);
	const [discard, setDiscard] = useState(false);
	const [included, setIncluded] = useState(false);
	// The clipboard may hold unrelated private data. A prior successful copy
	// is never evidence for pasting after another trip through the editor.
	const [step, setStep] = useState<
		"draft" | "busy" | "failed" | "copied" | "blank"
	>("draft");
	const form = step === "copied" || step === "blank";
	const copy = async () => {
		setStep("busy");
		try {
			const clipboard = await import("expo-clipboard");
			if (!(await clipboard.setStringAsync(draft)))
				throw new Error("Clipboard unavailable");
			setStep("copied");
		} catch {
			setStep("failed");
		}
	};
	return (
		<Sheet
			visible
			title={form ? t("mobile.safety.report.form") : title}
			onClose={() => (draft === seed ? onClose() : setDiscard(true))}
			detent="full"
			testID={SURFACE.reportSheet}
		>
			{form ? (
				<View className="gap-3">
					<View className="flex-row items-start gap-2">
						<BackButton
							testID={CONTROL.reportBack}
							accessibilityLabel={t("mobile.safety.report.back")}
							onPress={() => setStep("draft")}
						/>
						<Text className="flex-1 text-body text-ink">
							{t(
								step === "copied"
									? "mobile.safety.report.instructions"
									: "mobile.safety.report.blank_instructions",
							)}
						</Text>
					</View>
					<Suspense fallback={<ActivityIndicator />}>
						<SupportForm />
					</Suspense>
				</View>
			) : (
				<View className="gap-3">
					<Text className="text-body text-ink">
						{t("mobile.safety.report.review")}
					</Text>
					<Suspense fallback={<ActivityIndicator />}>
						<Textarea
							testID={CONTROL.reportDraft}
							label={t("mobile.safety.report.draft")}
							value={draft}
							onChangeText={setDraft}
							disabled={step === "busy"}
						/>
					</Suspense>
					{!included && !!details && (
						<Button
							testID={CONTROL.reportDetails}
							variant="outline"
							label={t("mobile.safety.report.include")}
							disabled={step === "busy"}
							onPress={() => {
								setDraft((text) => `${text}\n${details}`);
								setIncluded(true);
							}}
						/>
					)}
					<Text className="text-body-sm text-ink-muted">
						{t("mobile.safety.report.clipboard")}
					</Text>
					{step === "failed" && (
						<Text
							accessibilityRole="alert"
							className="text-body-sm text-danger"
						>
							{t("mobile.safety.report.copy_error")}
						</Text>
					)}
					<Button
						testID={CONTROL.reportCopy}
						label={t("mobile.safety.report.copy")}
						disabled={!draft.trim() || step === "busy"}
						loading={step === "busy"}
						onPress={() => void copy()}
					/>
					<Button
						testID={CONTROL.reportBlank}
						variant="quiet"
						label={t("mobile.safety.report.blank")}
						disabled={step === "busy"}
						onPress={() => setStep("blank")}
					/>
				</View>
			)}
			{/* Nest the confirmation so Cancel doesn't remount a partially
			 * completed form. Close, scrim and Android Back all use onClose. */}
			{discard && (
				<Suspense fallback={<ActivityIndicator />}>
					<Dialog
						visible
						title={title}
						body={t("mobile.safety.report.discard_title")}
						confirmLabel={t("mobile.safety.report.discard")}
						destructive
						onCancel={() => setDiscard(false)}
						onConfirm={onClose}
					/>
				</Suspense>
			)}
		</Sheet>
	);
}
