package expo.modules.lotsenative

import android.content.Context
import android.media.AudioAttributes
import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager

/** Vibration patterns you can tell apart in a pocket. Alarm-class, so they come even with the ringer off. */
object Buzz {
  private fun vibrator(ctx: Context): Vibrator =
    if (Build.VERSION.SDK_INT >= 31) {
      (ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
    } else {
      @Suppress("DEPRECATION")
      ctx.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
    }

  /** `pattern`: off, on, off, on… in milliseconds (the first number is the wait before the first pulse). */
  fun vibrate(ctx: Context, pattern: LongArray) {
    if (pattern.isEmpty()) return
    val v = vibrator(ctx)
    if (!v.hasVibrator()) return
    val effect = VibrationEffect.createWaveform(pattern, -1)
    if (Build.VERSION.SDK_INT >= 33) {
      v.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_ALARM))
    } else {
      @Suppress("DEPRECATION")
      v.vibrate(effect, AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
    }
  }
}
