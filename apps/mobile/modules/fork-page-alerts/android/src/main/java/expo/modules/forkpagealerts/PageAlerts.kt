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
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import org.json.JSONException
import org.json.JSONObject
import org.unifiedpush.android.connector.UnifiedPush
import org.unifiedpush.android.connector.data.PushEndpoint

/** What a page's service offers: its VAPID key, and the phones it has if it says so. */
class Offer(val publicKey: String, val phones: List<String>?)

/** Receives and shows alerts natively, so that they arrive without a running JS bridge. */
object PageAlerts {
  private const val STORE = "fork-page-alerts"
  private const val CHANNEL = "page-alerts"
  private const val TAG = "page-alert:"
  private const val EXPO_META = "expo.modules.notifications.default_notification_"

  private val BOLD = Regex("""\*\*(.+?)\*\*""")
  private val LINK = Regex("""\[([^\]]+)\]\([^)]+\)""")

  /** What the app asked for: [phones] are those the service has, by hash, null if it does not say. */
  private class Asked(val phones: List<String>?, val done: (Result<Unit>) -> Unit)

  private val waiting = ConcurrentHashMap<String, Asked>()

  // One at a time, so that a subscription is noted as sent before the next one is compared with it.
  private val sender = Executors.newSingleThreadExecutor()

  fun notes(context: Context): SharedPreferences =
    context.getSharedPreferences(STORE, Context.MODE_PRIVATE)

  /**
   * Subscribes at [address], and is [Asked.done] once the service has this phone. The address names
   * the registration: a page's id may come to mean another origin. [link] opens this app where the
   * page shows an alert; the alert's own text goes at its end.
   */
  fun subscribe(
    context: Context,
    address: String,
    offer: Offer,
    link: String,
    done: (Result<Unit>) -> Unit
  ) {
    notes(context).edit().putString("link:$address", link).apply()
    waiting.put(address, Asked(offer.phones, done))
      ?.done?.invoke(Result.failure(IllegalStateException("Asked again")))
    try {
      // This app's own distributor, whichever others are installed.
      UnifiedPush.saveDistributor(context, context.packageName)
      UnifiedPush.register(context, instance = address, vapid = offer.publicKey)
    } catch (error: UnifiedPush.VapidNotValidException) {
      waiting.remove(address)?.done?.invoke(Result.failure(error))
    }
  }

  /** Sends the subscription on if the service lacks it, also when Google renews it unasked. */
  fun registered(context: Context, address: String, endpoint: PushEndpoint) {
    val keys = endpoint.pubKeySet ?: return failed(address, "NO_KEYS")
    val subscription = JSONObject()
      .put("endpoint", endpoint.url).put("p256dh", keys.pubKey).put("auth", keys.auth).toString()
    sender.execute {
      val asked = waiting.remove(address)
      val forgotten = asked?.phones?.contains(sha256(endpoint.url)) == false
      val result = runCatching {
        if (forgotten || notes(context).getString("sent:$address", null) != subscription) {
          AlertService.keep(address, subscription)
          notes(context).edit().putString("sent:$address", subscription).commit()
        }
        Unit
      }
      asked?.done?.invoke(result)
    }
  }

  fun failed(address: String, reason: String) {
    waiting.remove(address)?.done?.invoke(Result.failure(IllegalStateException(reason)))
  }

  fun unregistered(context: Context, address: String) {
    notes(context).edit().remove("sent:$address").apply()
    failed(address, "UNREGISTERED")
  }

  private fun sha256(text: String) = MessageDigest.getInstance("SHA-256")
    .digest(text.toByteArray()).joinToString("") { "%02x".format(it) }

  fun show(
    context: Context,
    address: String,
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
      .setContentText(body.ifEmpty { plain(text) })
      .setStyle(NotificationCompat.BigTextStyle().bigText(plain(text)))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setDefaults(Notification.DEFAULT_ALL)
      .setWhen(now)
      .setAutoCancel(true)
      .setContentIntent(openAlert(context, address, title, text, now))
    appMeta(context, "color")?.let { notification.setColor(ContextCompat.getColor(context, it)) }
    // Posting under a tag again replaces that notification and alerts again.
    val tag = alert.optString("tag").ifEmpty { UUID.randomUUID().toString() }
    manager.notify("$TAG$address $tag", 0, notification.build())
  }

  /** A notification draws no Markdown; the page a tap opens gets the text as it came. */
  private fun plain(markdown: String) = markdown.replace(BOLD, "$1").replace(LINK, "$1")

  /** The icon and colour app.config.ts gives this app's notifications. */
  private fun appMeta(context: Context, name: String): Int? = context.packageManager
    .getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
    .metaData?.getInt(EXPO_META + name)?.takeIf { it != 0 }

  private fun openAlert(
    context: Context,
    address: String,
    title: String,
    text: String,
    at: Long
  ): PendingIntent? {
    val link = notes(context).getString("link:$address", null)
    val intent = context.packageManager.getLaunchIntentForPackage(context.packageName)
    if (link == null || intent == null) return null
    val alert = JSONObject().put("title", title).put("text", text).put("at", at)
    intent.setAction(Intent.ACTION_VIEW)
      // Encoded once for the page, which reads it from its fragment, and once for the link.
      .setData(Uri.parse(link + Uri.encode(Uri.encode(alert.toString()))))
      .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(
      context,
      0,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }
}
