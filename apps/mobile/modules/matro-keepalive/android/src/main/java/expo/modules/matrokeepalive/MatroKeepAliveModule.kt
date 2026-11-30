package expo.modules.matrokeepalive

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import android.os.PowerManager
import android.os.Bundle
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class MatroKeepAliveModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MatroKeepAlive")
    val timeoutEvent = "onServiceTimeout"
    Events(timeoutEvent)

    OnStartObserving(timeoutEvent) {
      OfflineService.setTimeoutListener { sendEvent(timeoutEvent, Bundle()) }
    }

    OnStopObserving(timeoutEvent) {
      OfflineService.setTimeoutListener(null)
    }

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

    // The active VPN network also exposes the transports and metering of its underlying connections.
    Function("isUnmeteredWifi") {
      val context = appContext.reactContext ?: return@Function false
      val manager = context.getSystemService(ConnectivityManager::class.java) ?: return@Function false
      val network = manager.activeNetwork ?: return@Function false
      val capabilities = manager.getNetworkCapabilities(network) ?: return@Function false
      capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
        capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
    }

    OnDestroy {
      OfflineService.setTimeoutListener(null)
      OfflineService.hide()
    }

    Function("isIgnoringBatteryOptimizations") {
      val context = appContext.reactContext ?: return@Function false
      context.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) == true
    }

    // AsyncStorage can't read a row over Android's 2 MB CursorWindow (0.8.0 kept every caption inline in a save's row).
    // This reads that one row in slices that each fit. JS calls it only after AsyncStorage has failed a read, so
    // AsyncStorage's own connection is already open and never reopens (and never deletes its database) because of this one.
    AsyncFunction("readStorageRow") { key: String ->
      val context = appContext.reactContext ?: return@AsyncFunction null
      readStorageRow(context, key)
    }

    // Battery saver: glass drops its backdrop blur and keeps the solid fill.
    Function("powerSaveMode") {
      val context = appContext.reactContext ?: return@Function false
      (context.getSystemService(Context.POWER_SERVICE) as PowerManager).isPowerSaveMode
    }
  }
}

// Characters per slice: at most 4 UTF-8 bytes each, so a slice stays well under the 2 MB window.
private const val SLICE = 256 * 1024
// Longest row read (32 MB of UTF-16, far above the 6 MB AsyncStorage database): above it JS gets null and keeps the video listed as unreadable, instead of running out of memory.
private const val MAX_CHARS = 16_000_000L
// The default handler deletes the database file on corruption, even for a read-only connection, which would wipe every save,
// the sign-in and the settings in RKStorage. This reader only fails its own read instead.
private val keepDatabase = DatabaseErrorHandler { }

private fun readStorageRow(context: Context, key: String): String? {
  val path = context.getDatabasePath("RKStorage")
  if (!path.exists()) return null
  // Read-only, and open only for this read: it never writes or changes the journal mode.
  return SQLiteDatabase.openDatabase(path.path, null, SQLiteDatabase.OPEN_READONLY, keepDatabase).use { db ->
    fun one(sql: String, vararg args: String) = db.rawQuery(sql, arrayOf(*args)).use { if (it.moveToFirst() && !it.isNull(0)) it.getString(0) else null }
    val length = one("SELECT length(value) FROM catalystLocalStorage WHERE key = ?", key)?.toLong() ?: return@use null
    if (length > MAX_CHARS) return@use null
    val text = StringBuilder(length.toInt())
    var start = 1L // SQLite counts characters from 1.
    while (start <= length) {
      val slice = one("SELECT substr(value, ?, ?) FROM catalystLocalStorage WHERE key = ?", start.toString(), SLICE.toString(), key)
      if (slice.isNullOrEmpty()) return@use null // The row changed or went away mid-read.
      text.append(slice)
      start += SLICE
    }
    text.toString()
  }
}
