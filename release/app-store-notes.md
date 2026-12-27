---
version: 0.3.11
---

Chats now clearly show when they are updating. While a conversation list is loading or refreshing, you will see a spinner and an updating status instead of only an old timestamp.

- Clear updating status: While chats load over a saved list or reconnect, the status pill shows a spinner and an updating message so you know the latest conversations are being fetched.
- Pull-to-refresh feedback: Refreshing an already connected list now shows updating feedback and keeps the refresh spinner visible until the read finishes.
- Honest status when not updating: A saved list that is stale but not actively fetching still shows its last-updated age, and connection refusals still show Offline.
