package expo.modules.matrokeepalive

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.PowerManager
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class MatroKeepAliveModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MatroKeepAlive")

    // percent < 0 shows an indeterminate bar.
    Function("show") { title: String, text: String, percent: Int ->
      val context = appContext.reactContext ?: return@Function false
      try {
        OfflineService.show(context, title, text, percent)
        true
      } catch (error: RuntimeException) {
        Log.w("MatroKeepAlive", "Could not start or update the offline download service", error)
        false
      }
    }

    Function("hide") {
      OfflineService.hide()
    }

    // Android's active network capabilities supply the metering state for Expo Network.
    Function("isUnmeteredWifi") {
      val context = appContext.reactContext ?: return@Function false
      val manager = context.getSystemService(ConnectivityManager::class.java) ?: return@Function false
      val network = manager.activeNetwork ?: return@Function false
      val capabilities = manager.getNetworkCapabilities(network) ?: return@Function false
      capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
        capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
    }

    OnDestroy {
      OfflineService.hide()
    }

    Function("isIgnoringBatteryOptimizations") {
      val context = appContext.reactContext ?: return@Function false
      context.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) == true
    }

    // Battery saver: glass drops its backdrop blur and keeps the solid fill.
    Function("powerSaveMode") {
      val context = appContext.reactContext ?: return@Function false
      (context.getSystemService(Context.POWER_SERVICE) as PowerManager).isPowerSaveMode
    }
  }
}
