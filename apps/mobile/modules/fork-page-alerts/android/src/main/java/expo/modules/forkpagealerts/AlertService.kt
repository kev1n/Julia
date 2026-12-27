package expo.modules.forkpagealerts

import android.net.Uri
import java.io.IOException
import java.util.concurrent.TimeUnit
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** An answer that is no yes. A [final] one says that asking again is of no use. */
class AlertsRefused(status: Int) : IOException("HTTP $status") {
  val final = status == GONE || status == NOT_FOUND

  private companion object {
    const val NOT_FOUND = 404
    const val GONE = 410
  }
}

/** The address where a page's origin offers its alerts. */
object AlertService {
  // A redirect could take the subscription to another origin, so none is followed.
  private val client = OkHttpClient.Builder()
    .followRedirects(false)
    .followSslRedirects(false)
    .callTimeout(15, TimeUnit.SECONDS)
    .build()

  fun offer(address: String): String = answer(Request.Builder().url(address))

  fun keep(address: String, subscription: String) {
    val page = Uri.parse(address)
    answer(
      Request.Builder().url(address)
        .header("Origin", "${page.scheme}://${page.encodedAuthority?.substringAfterLast('@')}")
        .post(subscription.toRequestBody("application/json".toMediaType()))
    )
  }

  private fun answer(request: Request.Builder): String =
    client.newCall(request.header("Cache-Control", "no-cache").build()).execute().use {
      if (!it.isSuccessful) throw AlertsRefused(it.code)
      it.body?.string().orEmpty()
    }
}
