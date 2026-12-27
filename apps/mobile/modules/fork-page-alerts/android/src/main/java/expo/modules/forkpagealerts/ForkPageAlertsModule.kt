package expo.modules.forkpagealerts

import android.content.Context
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.concurrent.thread
import org.unifiedpush.android.connector.UnifiedPush

/** Fork: alerts of the user's own web apps as this app's notifications (FORK.md "Outside pages"). */
class ForkPageAlertsModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("ForkPageAlerts")

    AsyncFunction("offer") { address: String, promise: Promise ->
      thread { promise.settle(runCatching { AlertService.offer(address) }) }
    }

    AsyncFunction("subscribe") {
        address: String,
        publicKey: String,
        phones: List<String>?,
        link: String,
        promise: Promise
      ->
      PageAlerts.subscribe(context, address, Offer(publicKey, phones), link, promise::settle)
    }

    Function("read") { key: String -> PageAlerts.notes(context).getString(key, null) }

    Function("write") { key: String, value: String ->
      PageAlerts.notes(context).edit().putString(key, value).apply()
    }
  }
}

private fun Promise.settle(result: Result<Any>) = result.fold(
  { resolve(if (it is Unit) null else it) },
  {
    val final = it is UnifiedPush.VapidNotValidException || (it is AlertsRefused && it.final)
    reject(if (final) "ERR_PAGE_ALERTS_FINAL" else "ERR_PAGE_ALERTS", it.message, it)
  }
)
