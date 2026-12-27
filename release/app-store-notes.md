---
version: 0.3.11
---

This update adds Places cards and foreground location sharing, and makes chats, typing, and model switching clearer and more reliable.

- Places and location: Chats can show Google Maps places cards and share your foreground location on request, with per-device consent controls in Settings.
- Clear chat updating status: A spinner and an updating message show while chats load or refresh (including pull-to-refresh), replacing a static timestamp.
- Steadier keyboard lift: Typing on a busy or streaming conversation keeps the composer above the keyboard and resets its lift cleanly when the keyboard hides.
- Ordered model switches: Sending a message and then switching models now dispatches the switch after the send settles, so the two requests do not cross and fail.
- Clear model pick feedback: Model and effort rows show a pending indicator and only confirm once applied, with clear feedback on refusal or when disconnected.
- Honest stale status: A chat list that is stale but not actively fetching still shows its last-updated age, and connection refusals still show Offline.
