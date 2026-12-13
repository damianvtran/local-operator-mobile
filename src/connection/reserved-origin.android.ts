export const TEST_ORIGIN = "https://review-companion.radienthq.com";

// A custom profile would hand this cookie jar to normal restore and push
// workers. Port, path, case and an absolute DNS spelling do not isolate cookies.
const finalDots = /\.+$/;
export const isReservedHost = (hostname: string) =>
	`https://${hostname.toLowerCase().replace(finalDots, "")}` === TEST_ORIGIN;
