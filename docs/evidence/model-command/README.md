# `/model` in the composer: native iOS simulator, before and after

Device: iPhone 18 Pro, iOS 27.2 simulator. One installed debug build for both sides (the change is JavaScript only); Metro served the JavaScript from each tree. Maestro 2.11.0 typed into the real `composer-input` and tapped the real `composer-send`.

BEFORE = `main` at `9ba8426b`. AFTER = `5e6b7b0c`.

Backend: a throwaway `lop mobile` daemon (0.130.4) with its own home folder, a fake model provider and synthetic chats. A small proxy in front of it logged every request, supplied the three-model list (QA Mock, QA Alpha, QA Beta), and held or refused requests on demand. The refusals in frame 05 are injected by that proxy, not produced by the daemon.

| Frame | Shows |
|---|---|
| 01-new-chat | BEFORE: `/model` in a new chat goes out as a chat message. AFTER: the picker opens; it also opens while the chat is being created, when its rows stay locked until the chat exists |
| 02-in-chat | BEFORE: `/model` and `/model test/beta` run but show nothing. AFTER: the picker opens, and the switch shows its result |
| 03-list-loading | Command list held back. BEFORE: sent as a chat message. AFTER: the picker opens |
| 04-reconnect-and-pending | BEFORE: blocked while reconnecting, and queued behind an unconfirmed first send. AFTER: the picker opens in both |
| 05-refused-and-dark | A refused pick, in the sheet and after closing it; picker, result and refusal in dark mode |
| 06-other-commands | An unknown `/command` still sends as text; a slow `/context` does not lock the input (#510) |

Not covered: Android, iPad, large text, a physical phone, a real model provider, a refused typed `/model <provider>/<id>` on Home, a typed switch on Home, dark "before" frames.
