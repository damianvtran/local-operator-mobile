import { useCallback, useState } from "react";
import { Platform, Text, View } from "react-native";

import { useConnection } from "@/features/auth/connection-provider";
import { runTunnelTest } from "@/features/auth/tunnel-test";
import type { TunnelTestVerdict } from "@/features/auth/tunnel-verdict";
import {
	verdictOpensWithDetail,
	verdictSentence,
} from "@/features/auth/tunnel-verdict";
import { t } from "@/i18n";
import { sentencePlatform } from "@/lib/platform";
import { CONTROL } from "@/ui/a11y";
import { Alert } from "@/ui/components/alert";
import { Button } from "@/ui/components/button";
import { Dialog } from "@/ui/components/dialog";
import { Input } from "@/ui/components/input";
import { SectionHeader } from "@/ui/components/section-header";
import { LTR_TEXT, useComposedDir } from "@/ui/direction";

/**
 * The saved own-tunnel, under Settings: edit it, test it again, remove it.
 *
 * **Why the test is not optional when the address or the password changed.** The
 * address is the only thing that tells this app which computer it is talking to,
 * and a saved-but-wrong one is not an error state — it is a phone that shows an
 * empty list and no reason. So the editor does what the setup screen does: the
 * change is written only after a real request answered, and the verdict is shown
 * on the spot. Testing an UNCHANGED tunnel is still one tap, because a reader who
 * changed something on the computer needs to know whether the phone can still
 * reach it.
 *
 * Nothing here logs, echoes or transmits the password anywhere but to the relay
 * under test; the field is the only place the value is ever rendered.
 */
export const OwnTunnelSettings = () => {
	/* For the offline verdict with a relay detail (`{detail}`-initial in ur): see
	 *  `verdictOpensWithDetail`. */
	const composedDir = useComposedDir();
	const { savedTunnel: saved } = useConnection();
	const {
		saveCustomRoute,
		removeCustomRoute,
		connectCustom,
		tunnelStoragePersistent,
	} = useConnection();

	const [editing, setEditing] = useState(false);
	const [url, setUrl] = useState("");
	const [password, setPassword] = useState("");
	const [allowInsecure, setAllowInsecure] = useState(false);
	const [verdict, setVerdict] = useState<TunnelTestVerdict | null>(null);
	const [busy, setBusy] = useState(false);
	const [removing, setRemoving] = useState(false);
	const [persistent, setPersistent] = useState<boolean | null>(null);

	const beginEdit = useCallback(async () => {
		setUrl(saved?.baseUrl ?? "");
		setPassword(saved?.password ?? "");
		setAllowInsecure(saved?.allowInsecure ?? false);
		setVerdict(null);
		setEditing(true);
		setPersistent(await tunnelStoragePersistent());
	}, [saved, tunnelStoragePersistent]);

	const test = useCallback(async () => {
		setBusy(true);
		setVerdict(null);
		const result = await runTunnelTest({ url, password, allowInsecure });
		setVerdict(result.verdict);
		setBusy(false);
	}, [allowInsecure, password, url]);

	/** One tap, on what is stored rather than on what is typed: the reader's
	 *  question is "can this phone still reach my computer", and that question does
	 *  not require opening a form. */
	const testSaved = useCallback(async () => {
		if (!saved) return;
		setBusy(true);
		setVerdict(null);
		const result = await runTunnelTest({
			url: saved.baseUrl,
			password: saved.password ?? "",
			allowInsecure: saved.allowInsecure,
		});
		setVerdict(result.verdict);
		setBusy(false);
	}, [saved]);

	const save = useCallback(async () => {
		setBusy(true);
		try {
			await saveCustomRoute({ url, password, allowInsecure });
			await connectCustom({ url, password, allowInsecure });
			setEditing(false);
		} finally {
			setBusy(false);
		}
	}, [allowInsecure, connectCustom, password, saveCustomRoute, url]);

	const remove = useCallback(async () => {
		setBusy(true);
		try {
			await removeCustomRoute();
			setRemoving(false);
			setEditing(false);
			setVerdict(null);
		} finally {
			setBusy(false);
		}
	}, [removeCustomRoute]);

	return (
		<View className="gap-2 pt-1">
			<SectionHeader label={t("mobile.computers.own_tunnel.title")} />
			{saved && !editing ? (
				<View className="gap-2">
					{/* Mono: a host:port is exactly the voice brand-kit § 3.5 rations mono
					 *  to (paths, ids, hosts), and it is the string a reader compares
					 *  character by character against what their tunnel printed (N1).
					 *  At large Android scales the port needs a second line. Use an LTR
					 *  layout too: Android does not honour writingDirection alone. */}
					<Text
						className="text-mono-sm text-ink"
						numberOfLines={Platform.OS === "android" ? undefined : 1}
						style={
							Platform.OS === "android"
								? { ...LTR_TEXT, direction: "ltr" }
								: undefined
						}
					>
						{saved.baseUrl}
					</Text>
					<Text className="text-body-sm text-ink-dim">
						{saved.password === null
							? t("mobile.settings.own_tunnel.not_saved")
							: t("mobile.settings.own_tunnel.kept_secure")}
					</Text>
					{/* `flex-wrap`: three controls in a row overflow a 320 pt phone at
					 *  200 % text (the `U-06` finding), so this row wraps instead. */}
					{verdict ? (
						<Alert
							severity={
								verdict.kind === "ok"
									? "success"
									: verdict.kind === "invalid"
										? "warning"
										: "error"
							}
							title={
								verdict.kind === "ok"
									? t("mobile.computers.own_tunnel.verdict_ok")
									: t("mobile.computers.own_tunnel.verdict_not_yet")
							}
							bodyDir={
								verdictOpensWithDetail(verdict) ? composedDir : undefined
							}
						>
							{/* The saved card's test button reads "Test again", so the
							 *  sentence names that label rather than the edit form's. */}
							{verdictSentence(
								verdict,
								sentencePlatform(),
								t("mobile.settings.own_tunnel.test_again"),
							)}
						</Alert>
					) : null}
					<View className="flex-row flex-wrap gap-2">
						<Button
							label={t("mobile.settings.own_tunnel.edit")}
							onPress={() => void beginEdit()}
							variant="outline"
							size="sm"
							testID={CONTROL.settingsTunnelEdit}
						/>
						<Button
							label={
								busy
									? t("mobile.computers.own_tunnel.testing")
									: t("mobile.settings.own_tunnel.test_again")
							}
							onPress={() => void testSaved()}
							loading={busy}
							disabled={busy}
							variant="quiet"
							size="sm"
							testID={CONTROL.settingsTunnelTest}
						/>
						<Button
							label={t("mobile.settings.own_tunnel.remove")}
							onPress={() => setRemoving(true)}
							variant="quiet"
							size="sm"
							testID={CONTROL.settingsTunnelRemove}
						/>
					</View>
				</View>
			) : null}

			{editing ? (
				<View className="gap-3">
					<Input
						label={t("mobile.computers.own_tunnel.url_label")}
						value={url}
						onChangeText={setUrl}
						placeholder="https://your-tunnel.example.com"
						autoCapitalize="none"
						testID={CONTROL.customUrlField}
					/>
					<Input
						label={t("mobile.computers.own_tunnel.password_label")}
						value={password}
						onChangeText={setPassword}
						placeholder={t("mobile.settings.own_tunnel.password_placeholder")}
						secureTextEntry
						autoCapitalize="none"
						testID={CONTROL.customPasswordField}
					/>
					<Button
						label={
							allowInsecure
								? t("mobile.computers.own_tunnel.insecure_allowed")
								: t("mobile.computers.own_tunnel.insecure_allow")
						}
						onPress={() => setAllowInsecure((value) => !value)}
						variant={allowInsecure ? "outline" : "quiet"}
						size="sm"
						testID={CONTROL.customInsecureOptIn}
					/>
					{persistent === false ? (
						<Alert
							severity="info"
							title={t("mobile.settings.own_tunnel.runtime_title")}
						>
							{t("mobile.settings.own_tunnel.runtime_body")}
						</Alert>
					) : null}
					<Button
						label={
							busy
								? t("mobile.computers.own_tunnel.testing")
								: t("mobile.computers.own_tunnel.test")
						}
						onPress={() => void test()}
						loading={busy}
						disabled={busy || url.trim().length === 0}
						testID={CONTROL.ownTunnelTest}
					/>
					{verdict ? (
						<Alert
							severity={
								verdict.kind === "ok"
									? "success"
									: verdict.kind === "invalid"
										? "warning"
										: "error"
							}
							title={
								verdict.kind === "ok"
									? t("mobile.computers.own_tunnel.verdict_ok")
									: t("mobile.computers.own_tunnel.verdict_not_yet")
							}
							bodyDir={
								verdictOpensWithDetail(verdict) ? composedDir : undefined
							}
						>
							{verdictSentence(verdict, sentencePlatform())}
						</Alert>
					) : null}
					<View className="flex-row flex-wrap gap-2">
						<Button
							label={t("mobile.common.save")}
							onPress={() => void save()}
							disabled={verdict?.kind !== "ok" || busy}
							testID={CONTROL.customConnect}
						/>
						<Button
							testID={CONTROL.settingsTunnelCancel}
							label={t("mobile.common.cancel")}
							onPress={() => setEditing(false)}
							variant="quiet"
						/>
					</View>
					{verdict?.kind !== "ok" ? (
						<Text className="text-body-sm text-ink-dim">
							{t("mobile.settings.own_tunnel.before_saving")}
						</Text>
					) : null}
				</View>
			) : null}

			{!saved && !editing ? (
				/* `outline`, not `quiet`: a full-width transparent label under a section
				 *  header reads as a centred caption — no boundary, no cue that it is
				 *  pressable — while the row above it in the same surface shows what a
				 *  control looks like (D10). */
				<Button
					label={t("mobile.computers.paths.own_title")}
					onPress={() => void beginEdit()}
					variant="outline"
					size="sm"
					testID={CONTROL.ownTunnelPathAction}
				/>
			) : null}

			<Dialog
				visible={removing}
				title={t("mobile.settings.own_tunnel.remove_title")}
				body={t("mobile.settings.own_tunnel.remove_body")}
				confirmLabel={t("mobile.settings.own_tunnel.remove")}
				onConfirm={() => void remove()}
				onCancel={() => setRemoving(false)}
				destructive
			/>
		</View>
	);
};
