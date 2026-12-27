package expo.modules.forkpagealerts

import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

/** Bound by the UnifiedPush connector for each event, also when the app is not running. */
class PageAlertsPushService : PushService() {
  override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) =
    PageAlerts.registered(applicationContext, instance, endpoint)

  override fun onMessage(message: PushMessage, instance: String) {
    // Only the page's server has the keys, so what does not decrypt is not from it.
    if (message.decrypted) PageAlerts.show(this, instance, message.content.decodeToString())
  }

  override fun onRegistrationFailed(reason: FailedReason, instance: String) =
    PageAlerts.failed(instance, reason.name)

  override fun onUnregistered(instance: String) =
    PageAlerts.unregistered(this, instance)
}
