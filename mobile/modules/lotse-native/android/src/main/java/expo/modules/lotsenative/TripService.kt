package expo.modules.lotsenative

import android.annotation.SuppressLint
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.Location
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority

/**
 * Runs while Lotse leads a trip, with its notification always visible: it keeps the app awake with
 * the screen off, sends the precise position (fused GPS) and a heartbeat every 15 s to the JS side,
 * which watches the trip and decides what to say. Positions are not stored here.
 */
class TripService : Service() {
  companion object {
    /** Set by the module: forwards events to JS. */
    @Volatile var listener: ((String, Map<String, Any?>) -> Unit)? = null
    @Volatile var instance: TripService? = null
    @Volatile var running = false
    const val TICK_MS = 15_000L

    fun start(ctx: Context, title: String, text: String, precise: Boolean) {
      val i = Intent(ctx, TripService::class.java)
      i.putExtra("title", title)
      i.putExtra("text", text)
      i.putExtra("precise", precise)
      ctx.startForegroundService(i)
    }

    fun stop(ctx: Context) {
      instance?.shutdown()
      ctx.stopService(Intent(ctx, TripService::class.java))
    }

    fun emit(name: String, data: Map<String, Any?>) {
      try {
        listener?.invoke(name, data)
      } catch (_: Throwable) {
        // JS is not there right now; the next heartbeat will catch up.
      }
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private var fused: FusedLocationProviderClient? = null
  private var precise: Boolean? = null
  private var wake: PowerManager.WakeLock? = null
  private var started = false

  private val tick =
    object : Runnable {
      override fun run() {
        emit("onTick", mapOf("at" to System.currentTimeMillis().toDouble()))
        main.postDelayed(this, TICK_MS)
      }
    }

  private val callback =
    object : LocationCallback() {
      override fun onLocationResult(result: LocationResult) {
        for (l in result.locations) emit("onLocation", toMap(l))
      }
    }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    instance = this
    fused = LocationServices.getFusedLocationProviderClient(this)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val title = intent?.getStringExtra("title") ?: "Lotse"
    val text = intent?.getStringExtra("text") ?: "Веду поездку"
    val p = intent?.getBooleanExtra("precise", true) ?: true
    Notes.channels(this)
    val n = Notes.trip(this, title, text)
    if (!started) {
      try {
        if (Build.VERSION.SDK_INT >= 29) startForeground(Notes.TRIP_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        else startForeground(Notes.TRIP_ID, n)
      } catch (e: Exception) {
        // No location permission (or the app was not in front): say why and give up cleanly.
        emit("onTripError", mapOf("message" to (e.message ?: e.javaClass.simpleName)))
        stopSelf()
        return START_NOT_STICKY
      }
      started = true
      running = true
      val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
      wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Lotse:trip").apply { acquire(4 * 60 * 60 * 1000L) }
      main.removeCallbacks(tick)
      main.post(tick)
    }
    update(title, text, p)
    return START_NOT_STICKY
  }

  /** New text in the trip notification; GPS precise (riding soon) or coarse (waiting at home). */
  fun update(title: String, text: String, p: Boolean) {
    if (!started) return
    getSystemService(NotificationManager::class.java).notify(Notes.TRIP_ID, Notes.trip(this, title, text))
    if (precise != p) request(p)
  }

  @SuppressLint("MissingPermission")
  private fun request(p: Boolean) {
    precise = p
    val f = fused ?: return
    f.removeLocationUpdates(callback)
    val req =
      LocationRequest.Builder(if (p) Priority.PRIORITY_HIGH_ACCURACY else Priority.PRIORITY_BALANCED_POWER_ACCURACY, if (p) 2_000L else 30_000L)
        .setMinUpdateIntervalMillis(if (p) 1_000L else 15_000L)
        .setWaitForAccurateLocation(false)
        .build()
    try {
      f.requestLocationUpdates(req, callback, Looper.getMainLooper())
    } catch (e: SecurityException) {
      emit("onTripError", mapOf("message" to "location permission"))
    }
  }

  fun shutdown() {
    if (!started) return
    started = false
    running = false
    main.removeCallbacks(tick)
    fused?.removeLocationUpdates(callback)
    wake?.let { if (it.isHeld) it.release() }
    wake = null
    if (Build.VERSION.SDK_INT >= 33) stopForeground(STOP_FOREGROUND_REMOVE)
    else {
      @Suppress("DEPRECATION")
      stopForeground(true)
    }
  }

  override fun onDestroy() {
    shutdown()
    if (instance === this) instance = null
    super.onDestroy()
  }

  private fun toMap(l: Location): Map<String, Any?> =
    mapOf(
      "lat" to l.latitude,
      "lon" to l.longitude,
      "acc" to (if (l.hasAccuracy()) l.accuracy.toDouble() else null),
      "speed" to (if (l.hasSpeed()) l.speed.toDouble() else null),
      "heading" to (if (l.hasBearing()) l.bearing.toDouble() else null),
      "at" to l.time.toDouble(),
    )
}
