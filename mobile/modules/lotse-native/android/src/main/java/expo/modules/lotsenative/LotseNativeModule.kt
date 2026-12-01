package expo.modules.lotsenative

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings
import android.speech.tts.TextToSpeech
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/** One piece of an announcement: its text and language ("ru", or "de" for a German stop name). */
class SpeechPart : Record {
  @Field val text: String = ""

  @Field val lang: String = "ru"
}

/** What the JS side of Lotse needs from Android: voice, vibration, notifications, the trip service, a small store. */
class LotseNativeModule : Module() {
  private val ctx: Context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  private fun prefs() = ctx.getSharedPreferences("lotse", Context.MODE_PRIVATE)

  private fun open(intent: Intent): Boolean {
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return try {
      (appContext.currentActivity ?: ctx).startActivity(intent)
      true
    } catch (_: Exception) {
      false
    }
  }

  override fun definition() =
    ModuleDefinition {
      Name("LotseNative")

      Events("onLocation", "onTick", "onTripError")

      OnCreate {
        TripService.listener = { name, data -> sendEvent(name, data) }
        appContext.reactContext?.let { Voice.init(it) }
      }

      OnDestroy {
        TripService.listener = null
      }

      // ---- voice ----
      AsyncFunction("speak") { text: String, pause: Boolean, promise: Promise ->
        Voice.speak(ctx, text, pause) { ok -> promise.resolve(ok) }
      }

      AsyncFunction("speakParts") { parts: List<SpeechPart>, pause: Boolean, promise: Promise ->
        Voice.speakParts(ctx, parts.map { Voice.Piece(it.text, it.lang) }, pause) { ok -> promise.resolve(ok) }
      }

      Function("stopSpeaking") { Voice.stop() }

      AsyncFunction("voiceInfo") { promise: Promise ->
        Voice.info(ctx) { info -> promise.resolve(info) }
      }

      Function("openVoiceSettings") {
        open(Intent("com.android.settings.TTS_SETTINGS")) || open(Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA))
      }

      // ---- vibration ----
      Function("vibrate") { pattern: List<Double> ->
        Buzz.vibrate(ctx, pattern.map { it.toLong() }.toLongArray())
      }

      // ---- trip service ----
      Function("startTrip") { title: String, text: String, precise: Boolean ->
        TripService.start(ctx, title, text, precise)
      }

      Function("updateTrip") { title: String, text: String, precise: Boolean ->
        TripService.instance?.update(title, text, precise)
      }

      Function("stopTrip") { TripService.stop(ctx) }

      Function("isTripRunning") { TripService.running }

      // ---- notifications ----
      Function("notify") { id: Int, title: String, text: String -> Notes.alert(ctx, id, title, text) }

      Function("cancelNotification") { id: Int -> Notes.cancel(ctx, id) }

      Function("canNotify") { Notes.canNotify(ctx) }

      // ---- store (settings, places, the current trip) ----
      Function("getItem") { key: String -> prefs().getString(key, null) }

      Function("setItem") { key: String, value: String? ->
        val e = prefs().edit()
        if (value == null) e.remove(key) else e.putString(key, value)
        e.apply()
      }

      // ---- system settings ----
      Function("ignoresBatteryLimits") {
        (ctx.getSystemService(Context.POWER_SERVICE) as PowerManager).isIgnoringBatteryOptimizations(ctx.packageName)
      }

      Function("askBatteryLimits") {
        open(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${ctx.packageName}"))) ||
          open(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
      }

      Function("openAppSettings") {
        open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}")))
      }
    }
}
