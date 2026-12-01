package expo.modules.lotsenative

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build

/** The trip's own notification (always there while Lotse leads a trip) and the alerts that pop up. */
object Notes {
  const val CH_TRIP = "lotse_trip"
  const val CH_ALERT = "lotse_alert"
  const val TRIP_ID = 4201
  private const val RED = 0xFFE4002B.toInt()

  fun channels(ctx: Context) {
    val nm = ctx.getSystemService(NotificationManager::class.java)
    val trip = NotificationChannel(CH_TRIP, "Поездка", NotificationManager.IMPORTANCE_LOW)
    trip.description = "Lotse ведёт поездку: когда выходить и где транспорт"
    trip.setShowBadge(false)
    nm.createNotificationChannel(trip)
    // Lotse speaks and vibrates itself, so the alert channel is silent and only pops up.
    val alert = NotificationChannel(CH_ALERT, "Важные моменты поездки", NotificationManager.IMPORTANCE_HIGH)
    alert.description = "Пора выходить, скоро ваша остановка, опоздания и План Б"
    alert.setSound(null, null)
    alert.enableVibration(false)
    alert.enableLights(true)
    alert.lightColor = Color.RED
    nm.createNotificationChannel(alert)
  }

  private fun openApp(ctx: Context, code: Int): PendingIntent? {
    val i = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return null
    i.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED
    return PendingIntent.getActivity(ctx, code, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  fun trip(ctx: Context, title: String, text: String): Notification {
    val b =
      Notification.Builder(ctx, CH_TRIP)
        .setSmallIcon(R.drawable.lotse_notify)
        .setColor(RED)
        .setContentTitle(title)
        .setContentText(text)
        .setStyle(Notification.BigTextStyle().bigText(text))
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setShowWhen(false)
        .setCategory(Notification.CATEGORY_NAVIGATION)
        .setVisibility(Notification.VISIBILITY_PUBLIC)
    openApp(ctx, 1)?.let { b.setContentIntent(it) }
    if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    return b.build()
  }

  fun canNotify(ctx: Context): Boolean {
    if (Build.VERSION.SDK_INT >= 33 && ctx.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
    return ctx.getSystemService(NotificationManager::class.java).areNotificationsEnabled()
  }

  fun alert(ctx: Context, id: Int, title: String, text: String) {
    if (!canNotify(ctx)) return
    channels(ctx)
    val b =
      Notification.Builder(ctx, CH_ALERT)
        .setSmallIcon(R.drawable.lotse_notify)
        .setColor(RED)
        .setContentTitle(title)
        .setContentText(text)
        .setStyle(Notification.BigTextStyle().bigText(text))
        .setAutoCancel(true)
        .setCategory(Notification.CATEGORY_REMINDER)
        .setVisibility(Notification.VISIBILITY_PUBLIC)
        .setTimeoutAfter(30 * 60 * 1000L)
    openApp(ctx, 2)?.let { b.setContentIntent(it) }
    ctx.getSystemService(NotificationManager::class.java).notify(id, b.build())
  }

  fun cancel(ctx: Context, id: Int) {
    ctx.getSystemService(NotificationManager::class.java).cancel(id)
  }
}
