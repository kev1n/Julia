package expo.modules.forkpagealerts

import android.content.Context
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Fork: alerts of the user's own web apps as this app's notifications (FORK.md "Outside pages"). */
class ForkPageAlertsModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("ForkPageAlerts")

    AsyncFunction("subscribe") {
        pageId: String,
        publicKey: String,
        show: String,
        scheme: String,
        promise: Promise
      ->
      PageAlerts.subscribe(context, pageId, publicKey, show, scheme) { result ->
        result.fold(
          { promise.resolve(it) },
          { promise.reject("ERR_PAGE_ALERTS", it.message, it) }
        )
      }
    }

    Function("read") { key: String -> PageAlerts.notes(context).getString(key, null) }

    Function("write") { key: String, value: String ->
      PageAlerts.notes(context).edit().putString(key, value).apply()
    }
  }
}
