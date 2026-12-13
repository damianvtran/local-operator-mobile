// The test workspace and its dedicated host are Android-only. Keep ordinary
// profiles unchanged on all other platforms (including the web export).
export const isReservedHost = (_hostname: string) => false;
