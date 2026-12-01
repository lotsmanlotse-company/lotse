package expo.modules.lotsenative

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale

/**
 * Speaks Lotse's announcements in Russian. While it speaks it takes audio focus, so music players
 * pause («pause») or play quieter («duck») and come back by themselves when the sentence is over.
 * The voice goes where the music goes (headphones, car), as navigation apps do.
 */
object Voice {
  /** One piece of a sentence and its language: "ru" or "de" (German stop names). */
  class Piece(val text: String, val lang: String)

  private class Pending(val parts: List<Piece>, val pause: Boolean, val done: (Boolean) -> Unit)

  private val NOOP: (Boolean) -> Unit = {}
  private val RU: Locale = Locale.forLanguageTag("ru-RU")
  private val DE: Locale = Locale.forLanguageTag("de-DE")

  private val main = Handler(Looper.getMainLooper())
  private var tts: TextToSpeech? = null
  private var ready = false
  private var failed = false
  private var language = "unknown"
  private var german = "unknown"
  private val queue = ArrayList<Pending>()
  private val waiting = ArrayList<() -> Unit>()
  private val callbacks = HashMap<String, (Boolean) -> Unit>()
  private var focus: AudioFocusRequest? = null
  private var held = false
  private var counter = 0
  private var app: Context? = null

  private val attrs: AudioAttributes =
    AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
      .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
      .build()

  fun init(ctx: Context) {
    main.post { initOnMain(ctx.applicationContext) }
  }

  private fun initOnMain(ctx: Context) {
    if (tts != null && !failed) return
    app = ctx
    failed = false
    ready = false
    tts = TextToSpeech(ctx) { status -> main.post { onInit(status) } }
  }

  private fun onInit(status: Int) {
    val t = tts
    if (status != TextToSpeech.SUCCESS || t == null) {
      failed = true
      language = "no_engine"
      flush(false)
      return
    }
    german = state(t.isLanguageAvailable(DE))
    language = state(t.setLanguage(RU))
    t.setAudioAttributes(attrs)
    // A touch slower than default: announcements are heard on the move, often over noise.
    t.setSpeechRate(0.95f)
    t.setOnUtteranceProgressListener(
      object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}

        override fun onDone(utteranceId: String?) {
          finish(utteranceId, true)
        }

        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) {
          finish(utteranceId, false)
        }

        override fun onError(utteranceId: String?, errorCode: Int) {
          finish(utteranceId, false)
        }

        override fun onStop(utteranceId: String?, interrupted: Boolean) {
          finish(utteranceId, false)
        }
      },
    )
    ready = true
    flush(true)
  }

  private fun state(code: Int): String =
    when (code) {
      TextToSpeech.LANG_MISSING_DATA -> "missing_data"
      TextToSpeech.LANG_NOT_SUPPORTED -> "not_supported"
      else -> if (code >= TextToSpeech.LANG_AVAILABLE) "ok" else "unknown"
    }

  private fun flush(ok: Boolean) {
    val q = ArrayList(queue)
    queue.clear()
    for (p in q) if (ok) speakNow(p.parts, p.pause, p.done) else p.done(false)
    val w = ArrayList(waiting)
    waiting.clear()
    for (cb in w) cb()
  }

  /** Says `text`; `done(true)` once it has been said, `done(false)` if it could not be (a phone call, no voice). */
  fun speak(ctx: Context, text: String, pause: Boolean, done: (Boolean) -> Unit) {
    speakParts(ctx, listOf(Piece(text, "ru")), pause, done)
  }

  /** Says the pieces one after another, each in its language, under one hold on the audio. */
  fun speakParts(ctx: Context, parts: List<Piece>, pause: Boolean, done: (Boolean) -> Unit) {
    main.post {
      if (tts == null || failed) initOnMain(ctx.applicationContext)
      if (ready) speakNow(parts, pause, done) else queue.add(Pending(parts, pause, done))
    }
  }

  private fun speakNow(parts: List<Piece>, pause: Boolean, done: (Boolean) -> Unit) {
    val t = tts
    val ctx = app
    val pieces = parts.filter { it.text.isNotBlank() }
    if (t == null || ctx == null || pieces.isEmpty() || language == "missing_data" || language == "not_supported") {
      done(false)
      return
    }
    val fresh = !(focus != null && held)
    if (!takeFocus(ctx, pause)) {
      // A phone call or another app holds the audio: stay quiet, the vibration and notification still come.
      done(false)
      return
    }
    // Let the music fade out before the first word.
    if (fresh) {
      counter += 1
      val id = "lotse-$counter"
      callbacks[id] = NOOP
      t.playSilentUtterance(350, TextToSpeech.QUEUE_ADD, id)
    }
    val params = Bundle()
    params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f)
    var ok = true
    var lastId = ""
    pieces.forEachIndexed { i, p ->
      t.setLanguage(if (p.lang == "de" && german == "ok") DE else RU)
      counter += 1
      val id = "lotse-$counter"
      lastId = id
      callbacks[id] = if (i == pieces.size - 1) done else NOOP
      if (t.speak(p.text, TextToSpeech.QUEUE_ADD, params, id) != TextToSpeech.SUCCESS) {
        callbacks.remove(id)
        ok = false
      }
    }
    t.setLanguage(RU)
    if (!ok) {
      // Answer once: the last piece's own callback no longer reports.
      if (callbacks[lastId] === done) callbacks[lastId] = NOOP
      if (callbacks.isEmpty()) releaseSoon()
      done(false)
    }
  }

  private fun finish(id: String?, ok: Boolean) {
    main.post {
      val cb = if (id != null) callbacks.remove(id) else null
      if (callbacks.isEmpty()) releaseSoon()
      cb?.invoke(ok)
    }
  }

  private fun takeFocus(ctx: Context, pause: Boolean): Boolean {
    // Several sentences in a row keep one hold on the audio, so the music does not blink in between.
    if (focus != null && held) return true
    val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    focus?.let { am.abandonAudioFocusRequest(it) }
    val req =
      AudioFocusRequest.Builder(if (pause) AudioManager.AUDIOFOCUS_GAIN_TRANSIENT else AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        .setAudioAttributes(attrs)
        .setWillPauseWhenDucked(false)
        .setOnAudioFocusChangeListener { change ->
          if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) held = false
        }
        .build()
    focus = req
    held = am.requestAudioFocus(req) != AudioManager.AUDIOFOCUS_REQUEST_FAILED
    return held
  }

  /** Give the audio back a moment after the last sentence, so the music does not jump in mid-word. */
  private fun releaseSoon() {
    main.postDelayed({
      if (callbacks.isEmpty()) {
        val ctx = app
        val req = focus
        if (ctx != null && req != null) {
          (ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager).abandonAudioFocusRequest(req)
          focus = null
          held = false
        }
      }
    }, 350)
  }

  fun stop() {
    main.post {
      tts?.stop()
      val cbs = ArrayList(callbacks.values)
      callbacks.clear()
      for (cb in cbs) cb(false)
      releaseSoon()
    }
  }

  /** Whether a Russian voice is ready: ok · missing_data (download it) · not_supported · no_engine. */
  fun info(ctx: Context, cb: (Map<String, Any?>) -> Unit) {
    main.post {
      if (tts == null || failed) initOnMain(ctx.applicationContext)
      val answer = {
        cb(mapOf("ready" to (ready && language == "ok"), "language" to language, "german" to german, "engine" to tts?.defaultEngine))
      }
      if (ready || failed) answer() else waiting.add(answer)
    }
  }
}
