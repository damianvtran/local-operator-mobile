/** Only the iOS build has a UIKit execution assertion. */
export function beginSendBackgroundTask(): () => void {
	return () => {};
}
