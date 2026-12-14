package dev.localoperator.teambridge

import android.app.NotificationManager
import android.content.Context
import android.os.Build
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.notifications.model.Notification
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.model.RemoteNotificationContent
import expo.modules.notifications.notifications.model.triggers.FirebaseNotificationTrigger
import org.json.JSONObject

/**
 * The wire → device session channel remap (ADR 0010 S4, §7 row 4 + dual-importance
 * Needs-you vs baseline routing).
 *
 * WHY. Session pushes always name `data.channelId = "sound.<v>"` (agent-server
 * `sessionpush/envelope.go`) so older Android builds keep remapping `sound.<v>`
 * to `alert.<v>` without dropping onto Expo's silent "Miscellaneous" channel.
 * Android fixes a channel's importance at creation, so this build creates TWO
 * device tiers (`src/notifications/sound-catalog.ts`):
 *   - `alert.<v>` at `IMPORTANCE_HIGH` (heads-up + sound) when `urgency == "high"`
 *     (Needs you: approvals, questions, urgent agent notices, errors);
 *   - `update.<v>` at `IMPORTANCE_DEFAULT` (shade-only + sound, no heads-up) for
 *     baseline Unread completions and digests (`urgency` absent or `"normal"`).
 *
 * SAFETY. If the preferred `update.<v>` channel does not exist on the device
 * yet (e.g. before the first JS channel sync after upgrade), baseline pushes
 * fall back to `alert.<v>` if that exists; if neither exists, the notification
 * is returned untouched. Any failure returns the notification untouched.
 *
 * The prefixes are the contract with `sound-catalog.ts`
 * (`WIRE_SESSION_CHANNEL_PREFIX`, `DEVICE_SESSION_CHANNEL_PREFIX`,
 * `BASELINE_SESSION_CHANNEL_PREFIX`); `session-channels.test.ts` reads this
 * file and fails if they drift.
 */
internal object SessionChannels {
  const val WIRE_PREFIX = "sound."
  const val DEVICE_PREFIX = "alert."
  const val BASELINE_PREFIX = "update."
  const val HIGH_URGENCY = "high"

  /** Read urgency from top-level FCM `data["urgency"]`, falling back to
   *  parsing `"urgency"` from `data["body"]` JSON (`pushData.urgency`). */
  fun urgencyFrom(data: Map<String, String>): String? {
    val direct = data["urgency"]?.trim()
    if (!direct.isNullOrEmpty()) return direct
    val body = data["body"] ?: return null
    return try {
      val json = JSONObject(body)
      if (json.isNull("urgency")) return null
      val parsed = json.optString("urgency", "").trim()
      parsed.ifEmpty { null }
    } catch (_: Throwable) {
      null
    }
  }

  /** Pure: the preferred device channel for a wire id and urgency, or null
   *  when it is not a session sound channel (Team Bridge's `team-bridge`,
   *  anything unknown). `"high"` maps to `alert.<v>`; baseline/absent maps to
   *  `update.<v>`. */
  fun deviceChannelFor(wire: String?, urgency: String? = null): String? {
    if (wire == null || !wire.startsWith(WIRE_PREFIX)) return null
    val value = wire.removePrefix(WIRE_PREFIX)
    if (value.isEmpty()) return null
    val prefix = if (urgency == HIGH_URGENCY) DEVICE_PREFIX else BASELINE_PREFIX
    return prefix + value
  }

  /** Pure: the `alert.<v>` fallback channel for a wire id when `update.<v>`
   *  has not been created on this device yet. */
  fun alertChannelFor(wire: String?): String? {
    if (wire == null || !wire.startsWith(WIRE_PREFIX)) return null
    val value = wire.removePrefix(WIRE_PREFIX)
    return if (value.isEmpty()) null else DEVICE_PREFIX + value
  }

  /**
   * The same notification with its channel rewritten, or `notification` itself
   * when nothing applies. Expo reads the channel from the trigger's
   * RemoteMessage (`FirebaseNotificationTrigger.getNotificationChannel`, a final
   * class), so the message is rebuilt with the one `channelId` entry changed.
   * Everything Expo later reads — title, text, the `body` JSON the tap router
   * parses, the tag/identifier, the origin date — is carried over unchanged.
   * The FCM priority is not (RemoteMessage.Builder cannot set it); on API 26+
   * it has no effect, because the channel's importance decides the heads-up.
   */
  fun remap(context: Context, notification: Notification): Notification {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return notification
    val request = notification.notificationRequest
    val trigger = request.trigger as? FirebaseNotificationTrigger ?: return notification
    val original = trigger.remoteMessage
    val wire = original.data["channelId"]
    val urgency = urgencyFrom(original.data)
    val preferred = deviceChannelFor(wire, urgency) ?: return notification
    val fallback = alertChannelFor(wire)
    return try {
      val manager = context.getSystemService(NotificationManager::class.java) ?: return notification
      val target = when {
        manager.getNotificationChannel(preferred) != null -> preferred
        fallback != null && fallback != preferred && manager.getNotificationChannel(fallback) != null -> fallback
        else -> return notification
      }
      val rebuilt = RemoteMessage.Builder(original.to ?: original.from ?: "local-operator")
        .apply {
          original.messageId?.let { setMessageId(it) }
          original.collapseKey?.let { setCollapseKey(it) }
          original.messageType?.let { setMessageType(it) }
          setTtl(original.ttl)
          setData(original.data + ("channelId" to target))
        }
        .build()
      Notification(
        NotificationRequest(request.identifier, RemoteNotificationContent(rebuilt), FirebaseNotificationTrigger(rebuilt)),
        notification.originDate,
      )
    } catch (_: Throwable) {
      notification
    }
  }
}
