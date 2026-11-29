package expo.modules.matrokeepalive

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext

class OfflineService : Service() {
  private var task: Pair<HeadlessJsTaskContext, Int>? = null
  private var wakeLock: PowerManager.WakeLock? = null
  private var wifiLock: WifiManager.WifiLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    synchronized(Companion) {
      starting = false
      val progress = requested
      val notification = build(this, progress ?: Progress("Saving offline", "", -1))
      try {
        if (Build.VERSION.SDK_INT >= 29) startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        else startForeground(ID, notification)
      } catch (error: RuntimeException) {
        requested = null
        Log.w(TAG, "Could not promote the offline download service", error)
        stopSelf()
        return START_NOT_STICKY
      }
      if (progress == null) {
        // A short download can finish before Android delivers onStartCommand.
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
      } else {
        running = this
        keepDownloadsRunning()
      }
    }
    return START_NOT_STICKY
  }

  @Suppress("DEPRECATION")
  @SuppressLint("WakelockTimeout") // The foreground service releases both locks when the queue drains.
  private fun keepDownloadsRunning() {
    if (wakeLock == null) {
      wakeLock = getSystemService(PowerManager::class.java)?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, TAG)?.apply { acquire() }
    }
    // Android 14+ remaps this to a screen-on low-latency lock.
    if (Build.VERSION.SDK_INT < 34 && wifiLock == null) {
      val wifi = applicationContext.getSystemService(WifiManager::class.java)
      try {
        wifiLock = wifi?.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, TAG)?.apply { acquire() }
      } catch (error: RuntimeException) {
        Log.w(TAG, "Could not acquire the offline download Wi-Fi lock", error)
      }
    }
    // React Native suspends its timers on Activity pause unless a headless task is active.
    if (task == null) {
      val react = (application as? ReactApplication)?.reactHost?.currentReactContext ?: return
      val tasks = HeadlessJsTaskContext.getInstance(react)
      task = tasks to tasks.startTask(HeadlessJsTaskConfig("MatroOfflineDownloads", Arguments.createMap(), 0, true))
    }
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    val listener = synchronized(Companion) {
      if (running !== this) {
        stopSelf()
        return
      }
      hide()
      timeoutListener
    }
    listener?.invoke()
  }

  override fun onDestroy() {
    synchronized(Companion) {
      if (running === this) {
        running = null
        requested = null
      }
    }
    task?.let { (tasks, id) -> tasks.finishTask(id) }
    wifiLock?.release()
    wakeLock?.release()
    super.onDestroy()
  }

  companion object {
    private const val ID = 7341
    private const val CHANNEL = "offline-service"
    private const val TAG = "Matro:OfflineDownloads"
    private data class Progress(val title: String, val text: String, val percent: Int)
    private var requested: Progress? = null
    private var starting = false
    private var running: OfflineService? = null
    private var timeoutListener: (() -> Unit)? = null

    @Synchronized
    fun setTimeoutListener(listener: (() -> Unit)?) {
      timeoutListener = listener
    }

    private fun build(context: Context, progress: Progress): Notification {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL) == null) {
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Offline downloads", NotificationManager.IMPORTANCE_LOW))
      }
      val open = context.packageManager.getLaunchIntentForPackage(context.packageName)
      val tap = open?.let { PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT) }
      val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, CHANNEL) else Notification.Builder(context)
      val (title, text, percent) = progress
      builder.setSmallIcon(android.R.drawable.stat_sys_download).setContentTitle(title).setContentText(text)
        .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(tap)
      if (percent >= 0) builder.setProgress(100, percent, false) else builder.setProgress(0, 0, true)
      return builder.build()
    }

    @Synchronized
    fun show(context: Context, title: String, text: String, percent: Int) {
      val progress = Progress(title, text, percent)
      requested = progress
      val service = running
      if (service != null) {
        service.getSystemService(NotificationManager::class.java)?.notify(ID, build(service, progress))
      } else if (!starting) {
        val intent = Intent(context, OfflineService::class.java)
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
        starting = true
      }
    }

    @Synchronized
    fun hide() {
      requested = null
      running?.stopSelf()
      running = null
    }
  }
}
