package expo.modules.matrokeepalive

import android.content.Context
import android.util.Log
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull

class WifiResumeWorker(appContext: Context, params: WorkerParameters) : CoroutineWorker(appContext, params) {
  override suspend fun doWork(): Result {
    val reactHost = (applicationContext as? ReactApplication)?.reactHost ?: return Result.failure()
    synchronized(lock) {
      activeWorkers++
      rescheduleRequested = false
    }
    var completed = false
    var shouldRetry = false
    try {
      val reactContext = ensureReactContext(reactHost)
      if (reactContext == null) {
        shouldRetry = true
      } else {
        completed = runHeadlessTask(reactContext)
        if (!completed) shouldRetry = true
      }
    } catch (error: CancellationException) {
      throw error
    } catch (error: RuntimeException) {
      Log.w(TAG, "Background Wi-Fi resume failed", error)
      shouldRetry = true
    } finally {
      synchronized(lock) {
        activeWorkers = (activeWorkers - 1).coerceAtLeast(0)
        if (rescheduleRequested) shouldRetry = true
        if (activeWorkers == 0) rescheduleRequested = false
      }
    }
    return if (shouldRetry || !completed) Result.retry() else Result.success()
  }

  private suspend fun ensureReactContext(reactHost: ReactHost): ReactContext? {
    reactHost.currentReactContext?.takeIf { it.hasActiveReactInstance() }?.let { return it }
    var listener: ReactInstanceEventListener? = null
    return try {
      withTimeoutOrNull(CONTEXT_TIMEOUT_MS) {
        suspendCancellableCoroutine { cont ->
          val eventListener = object : ReactInstanceEventListener {
            override fun onReactContextInitialized(context: ReactContext) {
              reactHost.removeReactInstanceEventListener(this)
              if (cont.isActive) cont.resume(context)
            }
          }
          listener = eventListener
          reactHost.addReactInstanceEventListener(eventListener)
          cont.invokeOnCancellation { reactHost.removeReactInstanceEventListener(eventListener) }
          val existing = reactHost.currentReactContext?.takeIf { it.hasActiveReactInstance() }
          if (existing != null) {
            reactHost.removeReactInstanceEventListener(eventListener)
            if (cont.isActive) cont.resume(existing)
          } else {
            reactHost.start()
          }
        }
      }
    } finally {
      listener?.let { reactHost.removeReactInstanceEventListener(it) }
    }
  }

  private suspend fun runHeadlessTask(reactContext: ReactContext): Boolean {
    val tasks = HeadlessJsTaskContext.getInstance(reactContext)
    val taskId = AtomicInteger(-1)
    var listener: HeadlessJsTaskEventListener? = null
    return try {
      val finished = withTimeoutOrNull(TASK_TIMEOUT_MS) {
        suspendCancellableCoroutine<Unit> { cont ->
          val eventListener = object : HeadlessJsTaskEventListener {
            override fun onHeadlessJsTaskStart(id: Int) = Unit
            override fun onHeadlessJsTaskFinish(id: Int) {
              if (id == taskId.get() && cont.isActive) cont.resume(Unit)
            }
          }
          listener = eventListener
          cont.invokeOnCancellation {
            tasks.removeTaskEventListener(eventListener)
            val id = taskId.get()
            if (id >= 0 && tasks.isTaskRunning(id)) tasks.finishTask(id)
          }
          UiThreadUtil.runOnUiThread {
            if (!cont.isActive) return@runOnUiThread
            if (!reactContext.hasActiveReactInstance()) {
              cont.resumeWithException(IllegalStateException("React instance is not active"))
              return@runOnUiThread
            }
            tasks.addTaskEventListener(eventListener)
            try {
              val id = tasks.startTask(HeadlessJsTaskConfig(TASK_NAME, Arguments.createMap(), 0, true))
              taskId.set(id)
              if (!cont.isActive) {
                tasks.removeTaskEventListener(eventListener)
                if (tasks.isTaskRunning(id)) tasks.finishTask(id)
              }
            } catch (error: RuntimeException) {
              tasks.removeTaskEventListener(eventListener)
              if (cont.isActive) cont.resumeWithException(error)
            }
          }
        }
      }
      finished != null
    } finally {
      listener?.let { tasks.removeTaskEventListener(it) }
      val id = taskId.get()
      if (id >= 0 && tasks.isTaskRunning(id)) tasks.finishTask(id)
    }
  }

  companion object {
    private const val TAG = "Matro:WifiResume"
    private const val WORK_NAME = "matro-wifi-resume"
    private const val TASK_NAME = "MatroWifiResume"
    private const val CONTEXT_TIMEOUT_MS = 30_000L
    // Stay below WorkManager's 10-minute JobScheduler execution limit so long batches hand off via retry().
    private const val TASK_TIMEOUT_MS = 9 * 60 * 1000L

    private val lock = Any()
    private var activeWorkers = 0
    private var rescheduleRequested = false

    fun schedule(context: Context) {
      val shouldEnqueue = synchronized(lock) {
        if (activeWorkers > 0) {
          rescheduleRequested = true
          false
        } else {
          true
        }
      }
      if (!shouldEnqueue) return
      try {
        val request = OneTimeWorkRequestBuilder<WifiResumeWorker>()
          .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).build())
          .build()
        WorkManager.getInstance(context.applicationContext)
          .enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.KEEP, request)
      } catch (error: RuntimeException) {
        Log.w(TAG, "Could not schedule background Wi-Fi resume", error)
      }
    }

    fun cancel(context: Context) {
      val shouldCancel = synchronized(lock) {
        rescheduleRequested = false
        activeWorkers == 0
      }
      if (!shouldCancel) return
      try {
        WorkManager.getInstance(context.applicationContext).cancelUniqueWork(WORK_NAME)
      } catch (error: RuntimeException) {
        Log.w(TAG, "Could not cancel background Wi-Fi resume", error)
      }
    }
  }
}
