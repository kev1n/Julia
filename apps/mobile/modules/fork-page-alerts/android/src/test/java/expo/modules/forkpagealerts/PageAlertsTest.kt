package expo.modules.forkpagealerts

import android.app.Activity
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.unifiedpush.android.connector.data.PublicKeySet
import org.unifiedpush.android.connector.data.PushEndpoint

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 33, 36], manifest = Config.NONE)
class PageAlertsTest {
  private lateinit var context: Application
  private lateinit var manager: NotificationManager

  @Before
  fun setUp() {
    context = RuntimeEnvironment.getApplication()
    manager = context.getSystemService(NotificationManager::class.java)
    val launcher = ComponentName(context, Activity::class.java)
    shadowOf(context.packageManager).addActivityIfNotPresent(launcher)
    shadowOf(context.packageManager).addIntentFilterForActivity(
      launcher,
      IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) }
    )
    val link = "app://pages/mail?at=${Uri.encode("https://tools.example.com/alerts#")}"
    PageAlerts.notes(context).edit().putString("link:$MAIL", link).commit()
  }

  private fun payload(text: String) = JSONObject()
    .put("title", "Disk full").put("body", "Short").put("text", text).put("tag", "disk").toString()

  @Test
  fun aTapLeadsToTheTextOfTheAlert() {
    val text = "**90 %** of [a & b](https://tools.example.com) # c\nü"
    PageAlerts.show(context, MAIL, payload(text), now = 7)
    val shown = manager.activeNotifications.single().notification
    assertEquals(
      "90 % of a & b # c\nü",
      shown.extras.getCharSequence(Notification.EXTRA_BIG_TEXT).toString()
    )
    val link = shadowOf(shown.contentIntent).savedIntent.data!!
    assertEquals("app://pages/mail", link.toString().substringBefore('?'))
    val place = link.getQueryParameter("at")!!
    assertEquals("https://tools.example.com/alerts", place.substringBefore('#'))
    val alert = JSONObject(Uri.decode(place.substringAfter('#')))
    assertEquals("Disk full", alert.getString("title"))
    assertEquals(text, alert.getString("text"))
    assertEquals(7, alert.getLong("at"))
  }

  @Test
  fun aSecondAlertUnderATagReplacesTheFirstAndAlertsAgain() {
    PageAlerts.show(context, MAIL, payload("one"))
    PageAlerts.show(context, MAIL, payload("two"))
    val shown = manager.activeNotifications.single().notification
    assertEquals("two", shown.extras.getCharSequence(Notification.EXTRA_BIG_TEXT).toString())
    assertEquals(0, shown.flags and Notification.FLAG_ONLY_ALERT_ONCE)
  }

  @Test
  fun aPayloadThatIsNoAlertShowsNothing() {
    PageAlerts.show(context, MAIL, "hello")
    assertTrue(manager.activeNotifications.isEmpty())
  }

  @Test
  fun alertsOfTwoPagesAndUntaggedOnesStandSideBySide() {
    PageAlerts.show(context, MAIL, payload("one"))
    PageAlerts.show(context, "https://other.example.com/api/alerts", payload("two"))
    assertEquals(2, manager.activeNotifications.size)
    PageAlerts.show(context, MAIL, "{\"title\":\"three\"}", now = 7)
    PageAlerts.show(context, MAIL, "{\"title\":\"four\"}", now = 7)
    assertEquals(4, manager.activeNotifications.size)
  }

  @Test
  fun aRenewedEndpointReachesTheServiceUnasked() = MockWebServer().use { service ->
    val address = service.url("/api/alerts").toString()
    service.enqueue(MockResponse().setResponseCode(201))
    PageAlerts.registered(context, address, endpoint(1))
    val sent = service.takeRequest(5, TimeUnit.SECONDS)!!
    assertEquals("POST", sent.method)
    assertEquals(address.removeSuffix("/api/alerts"), sent.getHeader("Origin"))
    val body = JSONObject(sent.body.readUtf8())
    assertEquals("https://push.example.com/1", body.getString("endpoint"))
    assertEquals("key", body.getString("p256dh"))
    assertEquals("auth", body.getString("auth"))
    assertTrue(ask(address, null, endpoint(1)).isSuccess)
    assertEquals(1, service.requestCount)

    // One that could not be sent is sent when the app asks again.
    service.enqueue(MockResponse().setResponseCode(502))
    PageAlerts.registered(context, address, endpoint(2))
    service.enqueue(MockResponse().setResponseCode(201))
    assertTrue(ask(address, null, endpoint(2)).isSuccess)
    assertEquals(3, service.requestCount)
  }

  @Test
  fun aPhoneTheServiceForgotIsSentAgain() = MockWebServer().use { service ->
    val address = service.url("/api/alerts").toString()
    repeat(2) { service.enqueue(MockResponse().setResponseCode(201)) }
    ask(address, null, endpoint(1))
    ask(address, listOf(HASH_OF_1), endpoint(1))
    assertEquals(1, service.requestCount)
    ask(address, listOf("another"), endpoint(1))
    assertEquals(2, service.requestCount)
  }

  @Test
  fun aRedirectIsNotFollowed() = MockWebServer().use { other ->
    MockWebServer().use { service ->
      val address = service.url("/api/alerts").toString()
      repeat(2) {
        service.enqueue(
          MockResponse().setResponseCode(307).setHeader("Location", other.url("/api/alerts"))
        )
        other.enqueue(MockResponse().setBody("{}"))
      }
      assertTrue(runCatching { AlertService.offer(address) }.isFailure)
      assertTrue(ask(address, null, endpoint(1)).isFailure)
      assertEquals(2, service.requestCount)
      assertEquals(0, other.requestCount)
    }
  }

  private fun endpoint(number: Int) =
    PushEndpoint("https://push.example.com/$number", PublicKeySet("key", "auth"), false)

  /** The app asks, and Google's service answers with [endpoint]. */
  private fun ask(address: String, phones: List<String>?, endpoint: PushEndpoint): Result<Unit> {
    val outcome = CompletableFuture<Result<Unit>>()
    // Robolectric has no Android key store, so the connector itself fails here.
    runCatching {
      val offer = Offer("k".repeat(87), phones)
      PageAlerts.subscribe(context, address, offer, "app://", outcome::complete)
    }
    PageAlerts.registered(context, address, endpoint)
    return outcome.get(5, TimeUnit.SECONDS)
  }

  private companion object {
    /** `printf %s https://push.example.com/1 | sha256sum` */
    const val HASH_OF_1 = "8dd0d552718c5ad0827548b1ea199b5f640e3d6ec8856da362e36941c9566ddb"
    const val MAIL = "https://tools.example.com/api/alerts"
  }
}
