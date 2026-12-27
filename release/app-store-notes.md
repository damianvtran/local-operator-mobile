---
version: 0.3.11
---

This update keeps chats and typing reliable. You can see when chats are updating, and the message box stays above the keyboard on busy conversations.

- Clear updating status: While chats load over a saved list or reconnect, the status pill shows a spinner and an updating message so you know the latest conversations are being fetched.
- Pull-to-refresh feedback: Refreshing an already connected chat list now shows updating feedback and keeps the refresh spinner visible until the read finishes.
- Steadier keyboard lift: Focusing the message box and typing on a busy or streaming conversation keeps the composer above the keyboard instead of dropping underneath it, and resets its lift cleanly when the keyboard hides.
- Honest status: A saved list that is stale but not actively fetching still shows its last-updated age, and connection refusals still show Offline.
