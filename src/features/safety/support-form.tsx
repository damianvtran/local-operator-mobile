import { useState } from "react";
import { Text, useWindowDimensions, View } from "react-native";
import { WebView } from "react-native-webview";
import { t } from "@/i18n";
import { CONTROL, SURFACE } from "@/ui/a11y";
import { Button } from "@/ui/components/button";

// Do not embed the general contact page: its in-document router can reach
// marketing pages without a load request the WebView could reject. The
// dedicated form has no site navigation and must serve this exact URL.
const REPORT_URL = "https://radienthq.com/mobile-report";
const SUPPORT_EMAIL = "support@radienthq.com";

// RNCWebChromeClient can grant a top-level document permissions already
// granted to the app. Instead the form runs cross-origin in a sandbox with
// device features denied, no top navigation, popups, downloads or referrer.
// The parent is static: no report data, injected JS or message bridge. Only
// Radient's own form can collect data and show the outcome of a submission.
export const contactDocument = `<!doctype html>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${REPORT_URL}; style-src 'unsafe-inline'; base-uri 'none'">
<style>html,body,iframe{margin:0;border:0;width:100%;height:100%;display:block}</style>
<iframe title="Radient" src="${REPORT_URL}" referrerpolicy="no-referrer" sandbox="allow-scripts allow-forms allow-same-origin" allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'; payment 'none'"></iframe>`;

export const allowSupportNavigation = ({ url }: { url: string }) =>
	url === "about:blank" || url === REPORT_URL;

export default function SupportForm() {
	const { height } = useWindowDimensions();
	const [failed, setFailed] = useState(false);
	const [revision, reload] = useState(0);
	return failed ? (
		<View className="gap-3">
			<Text accessibilityRole="alert" className="text-body text-danger">
				{t("mobile.safety.report.load_error")}
			</Text>
			<Button
				testID={CONTROL.reportRetry}
				label={t("mobile.refusal.action.retry")}
				onPress={() => setFailed(false)}
			/>
		</View>
	) : (
		<View className="gap-2">
			{/* A failed subframe need not fire the host WebView's onError. Keep
			 * the contact address and a user-driven retry outside the frame. */}
			<View className="flex-row flex-wrap items-center justify-between gap-1">
				<Text className="text-body-sm text-ink-muted" selectable>
					{SUPPORT_EMAIL}
				</Text>
				<Button
					variant="quiet"
					size="sm"
					testID={CONTROL.reportRetry}
					label={t("mobile.computers.refresh")}
					onPress={() => reload((n) => n + 1)}
				/>
			</View>
			<View style={{ height }}>
				<WebView
					key={revision}
					testID={SURFACE.reportForm}
					source={{ html: contactDocument }}
					// A non-matching originWhitelist hands the URL to Linking. Route
					// ALL schemes through the rejecting predicate instead.
					originWhitelist={["*"]}
					onShouldStartLoadWithRequest={allowSupportNavigation}
					onOpenWindow={() => {
						/* No external navigation. */
					}}
					setSupportMultipleWindows
					javaScriptCanOpenWindowsAutomatically={false}
					allowFileAccess={false}
					allowFileAccessFromFileURLs={false}
					allowUniversalAccessFromFileURLs={false}
					geolocationEnabled={false}
					allowsProtectedMedia={false}
					sharedCookiesEnabled={false}
					thirdPartyCookiesEnabled={false}
					mixedContentMode="never"
					cacheEnabled={false}
					nestedScrollEnabled
					startInLoadingState
					onError={() => setFailed(true)}
					onHttpError={({ nativeEvent }) => {
						if (nativeEvent.url === REPORT_URL) setFailed(true);
					}}
					onRenderProcessGone={() => setFailed(true)}
				/>
			</View>
		</View>
	);
}
