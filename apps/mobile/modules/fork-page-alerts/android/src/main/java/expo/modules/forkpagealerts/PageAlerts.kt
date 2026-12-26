package expo.modules.forkpagealerts

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONException
import org.json.JSONObject
import org.unifiedpush.android.connector.UnifiedPush
import org.unifiedpush.android.connector.data.PushEndpoint

/** Receives and shows alerts natively, so that they arrive without a running JS bridge. */
object PageAlerts {
  private const val STORE = "fork-page-alerts"
  private const val CHANNEL = "page-alerts"
  private const val TAG = "page-alert:"
  private const val EXPO_META = "expo.modules.notifications.default_notification_"

  private val waiting = ConcurrentHashMap<String, (Result<Map<String, String>>) -> Unit>()

  fun notes(context: Context): SharedPreferences =
    context.getSharedPreferences(STORE, Context.MODE_PRIVATE)

  /** Answers with the page's push subscription, the same one until Google's service renews it. */
  fun subscribe(
    context: Context,
    pageId: String,
    publicKey: String,
    show: String,
    scheme: String,
    done: (Result<Map<String, String>>) -> Unit
  ) {
    notes(context).edit().putString("show:$pageId", show).putString("scheme", scheme).apply()
    waiting.put(pageId, done)?.invoke(Result.failure(IllegalStateException("Asked again")))
    try {
      // This app's own distributor, whichever others are installed.
      UnifiedPush.saveDistributor(context, context.packageName)
      UnifiedPush.register(context, instance = pageId, vapid = publicKey)
    } catch (error: UnifiedPush.VapidNotValidException) {
      waiting.remove(pageId)?.invoke(Result.failure(error))
    }
  }

  fun registered(pageId: String, endpoint: PushEndpoint) {
    val keys = endpoint.pubKeySet ?: return failed(pageId, "NO_KEYS")
    waiting.remove(pageId)?.invoke(
      Result.success(
        mapOf("endpoint" to endpoint.url, "p256dh" to keys.pubKey, "auth" to keys.auth)
      )
    )
  }

  fun failed(pageId: String, reason: String) {
    waiting.remove(pageId)?.invoke(Result.failure(IllegalStateException(reason)))
  }

  fun show(
    context: Context,
    pageId: String,
    payload: String,
    now: Long = System.currentTimeMillis()
  ) {
    val alert = try {
      JSONObject(payload)
    } catch (_: JSONException) {
      return
    }
    val title = alert.optString("title")
    val body = alert.optString("body")
    val text = alert.optString("text").ifEmpty { body }
    val manager = context.getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= 26) {
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL, "Alerts", NotificationManager.IMPORTANCE_HIGH)
      )
    }
    val notification = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(appMeta(context, "icon") ?: context.applicationInfo.icon)
      .setContentTitle(title)
      .setContentText(body.ifEmpty { text })
      .setStyle(NotificationCompat.BigTextStyle().bigText(text))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setDefaults(Notification.DEFAULT_ALL)
      .setWhen(now)
      .setAutoCancel(true)
      .setContentIntent(openAlert(context, pageId, title, text, now))
    appMeta(context, "color")?.let { notification.setColor(ContextCompat.getColor(context, it)) }
    // Posting under a tag again replaces that notification and alerts again.
    manager.notify(TAG + alert.optString("tag").ifEmpty { "$now" }, 0, notification.build())
  }

  /** The icon and colour app.config.ts gives this app's notifications. */
  private fun appMeta(context: Context, name: String): Int? = context.packageManager
    .getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
    .metaData?.getInt(EXPO_META + name)?.takeIf { it != 0 }

  private fun openAlert(
    context: Context,
    pageId: String,
    title: String,
    text: String,
    at: Long
  ): PendingIntent? {
    val scheme = notes(context).getString("scheme", null)
    val show = notes(context).getString("show:$pageId", null)
    val intent = context.packageManager.getLaunchIntentForPackage(context.packageName)
    if (scheme == null || show == null || intent == null) return null
    val alert = JSONObject().put("title", title).put("text", text).put("at", at)
    val place = "$show#${Uri.encode(alert.toString())}"
    intent.setAction(Intent.ACTION_VIEW)
      .setData(Uri.parse("$scheme://pages/${Uri.encode(pageId)}?at=${Uri.encode(place)}"))
      .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(
      context,
      0,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }
}
