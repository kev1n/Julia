package expo.modules.forkpagealerts

import android.app.Activity
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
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
    PageAlerts.notes(context).edit().putString("link:mail", "app://pages/mail?at=%2Falerts%23")
      .commit()
  }

  private fun payload(text: String) = JSONObject()
    .put("title", "Disk full").put("body", "Short").put("text", text).put("tag", "disk").toString()

  @Test
  fun aTapLeadsToTheTextOfTheAlert() {
    val text = "**90 %** of [a & b](https://tools.example.com) # c\nü"
    PageAlerts.show(context, "mail", payload(text), now = 7)
    val shown = manager.activeNotifications.single().notification
    assertEquals(
      "90 % of a & b # c\nü",
      shown.extras.getCharSequence(Notification.EXTRA_BIG_TEXT).toString()
    )
    val link = shadowOf(shown.contentIntent).savedIntent.data!!
    assertEquals("app://pages/mail", link.toString().substringBefore('?'))
    val place = link.getQueryParameter("at")!!
    assertEquals("/alerts", place.substringBefore('#'))
    val alert = JSONObject(Uri.decode(place.substringAfter('#')))
    assertEquals("Disk full", alert.getString("title"))
    assertEquals(text, alert.getString("text"))
    assertEquals(7, alert.getLong("at"))
  }

  @Test
  fun aSecondAlertUnderATagReplacesTheFirstAndAlertsAgain() {
    PageAlerts.show(context, "mail", payload("one"))
    PageAlerts.show(context, "mail", payload("two"))
    val shown = manager.activeNotifications.single().notification
    assertEquals("two", shown.extras.getCharSequence(Notification.EXTRA_BIG_TEXT).toString())
    assertEquals(0, shown.flags and Notification.FLAG_ONLY_ALERT_ONCE)
  }

  @Test
  fun aPayloadThatIsNoAlertShowsNothing() {
    PageAlerts.show(context, "mail", "hello")
    assertTrue(manager.activeNotifications.isEmpty())
  }
}
