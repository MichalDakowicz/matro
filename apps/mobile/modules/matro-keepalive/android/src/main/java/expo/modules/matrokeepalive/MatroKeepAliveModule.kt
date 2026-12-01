package expo.modules.matrokeepalive

import android.content.Context
import android.content.res.Configuration
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import android.hardware.Sensor
import android.hardware.SensorManager
import android.os.Build
import android.os.PowerManager
import android.os.Bundle
import android.util.Log
import android.view.OrientationEventListener
import android.view.Surface
import android.view.WindowManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class MatroKeepAliveModule : Module() {
  private val orientationLock = Any()
  private var orientationListener: OrientationEventListener? = null
  private var observingOrientation = false
  private var lastPhysicalOrientation: String? = null

  private fun currentDisplayRotation(context: Context): Int? {
    val activity = appContext.currentActivity
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      return activity?.display?.rotation
    }
    val windowManager = (activity ?: context).getSystemService(Context.WINDOW_SERVICE) as? WindowManager
    @Suppress("DEPRECATION")
    return windowManager?.defaultDisplay?.rotation
  }

  private fun isPortraitNatural(context: Context): Boolean {
    val rotation = currentDisplayRotation(context) ?: return true
    val orientation = (appContext.currentActivity ?: context).resources.configuration.orientation
    return when (rotation) {
      Surface.ROTATION_0, Surface.ROTATION_180 -> orientation != Configuration.ORIENTATION_LANDSCAPE
      Surface.ROTATION_90, Surface.ROTATION_270 -> orientation == Configuration.ORIENTATION_LANDSCAPE
      else -> true
    }
  }

  private fun startPhysicalOrientation(eventName: String) {
    synchronized(orientationLock) {
      observingOrientation = true
      lastPhysicalOrientation = null
      orientationListener?.disable()
      orientationListener = null
      val context = appContext.reactContext ?: return@synchronized
      val portraitNatural = isPortraitNatural(context)
      val listener = object : OrientationEventListener(context, SensorManager.SENSOR_DELAY_UI) {
        override fun onOrientationChanged(degrees: Int) {
          val next = classifyPhysicalOrientation(degrees, portraitNatural) ?: return
          synchronized(orientationLock) {
            if (!observingOrientation || next == lastPhysicalOrientation) return@onOrientationChanged
            lastPhysicalOrientation = next
          }
          sendEvent(eventName, mapOf("orientation" to next))
        }
      }
      if (listener.canDetectOrientation()) {
        orientationListener = listener
        listener.enable()
      }
    }
  }

  private fun stopPhysicalOrientation(clearObserving: Boolean) {
    synchronized(orientationLock) {
      if (clearObserving) observingOrientation = false
      lastPhysicalOrientation = null
      orientationListener?.disable()
      if (clearObserving) orientationListener = null
    }
  }

  override fun definition() = ModuleDefinition {
    Name("MatroKeepAlive")
    val timeoutEvent = "onServiceTimeout"
    val orientationEvent = "onPhysicalOrientation"
    Events(timeoutEvent, orientationEvent)

    OnStartObserving(timeoutEvent) {
      OfflineService.setTimeoutListener { sendEvent(timeoutEvent, Bundle()) }
    }

    OnStopObserving(timeoutEvent) {
      OfflineService.setTimeoutListener(null)
    }

    OnStartObserving(orientationEvent) {
      startPhysicalOrientation(orientationEvent)
    }

    OnStopObserving(orientationEvent) {
      stopPhysicalOrientation(clearObserving = true)
    }

    OnActivityEntersBackground {
      stopPhysicalOrientation(clearObserving = false)
    }

    OnActivityEntersForeground {
      synchronized(orientationLock) {
        if (observingOrientation) {
          lastPhysicalOrientation = null
          orientationListener?.enable()
        }
      }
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
      isUnmeteredWifi(context)
    }

    Function("scheduleWifiResume") {
      appContext.reactContext?.let { WifiResumeWorker.schedule(it) }
    }

    Function("cancelWifiResume") {
      appContext.reactContext?.let { WifiResumeWorker.cancel(it) }
    }

    OnDestroy {
      OfflineService.setTimeoutListener(null)
      OfflineService.hide()
      stopPhysicalOrientation(clearObserving = true)
    }

    Function("canObservePhysicalOrientation") {
      val context = appContext.reactContext ?: return@Function false
      val sensors = context.getSystemService(Context.SENSOR_SERVICE) as? SensorManager ?: return@Function false
      sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) != null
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

internal fun isUnmeteredWifi(context: Context): Boolean {
  val manager = context.getSystemService(ConnectivityManager::class.java) ?: return false
  val network = manager.activeNetwork ?: return false
  val capabilities = manager.getNetworkCapabilities(network) ?: return false
  return capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
    capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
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

// Physical orientation from the accelerometer, independent of Activity.requestedOrientation.
// Uses ±35° arcs around upright/sideways with 20° dead zones around diagonals to avoid chatter.
private fun classifyPhysicalOrientation(degrees: Int, portraitNatural: Boolean): String? {
  if (degrees == OrientationEventListener.ORIENTATION_UNKNOWN) return null
  val normalized = ((degrees % 360) + 360) % 360
  val nearZero = normalized <= 35 || normalized >= 325
  val nearSide = normalized in 55..125 || normalized in 235..305
  val nearInvert = normalized in 145..215
  return if (portraitNatural) {
    when {
      nearZero -> "portrait"
      nearSide -> "landscape"
      else -> null
    }
  } else {
    when {
      nearSide -> "portrait"
      nearZero || nearInvert -> "landscape"
      else -> null
    }
  }
}
