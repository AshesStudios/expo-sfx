package expo.modules.sfx

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.SoundPool
import android.net.Uri
import android.util.Log
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CompletableDeferred

// What play() returns; must match src/PlayStatus.ts.
private const val STARTED = 0
private const val SILENCED = 1
private const val NOT_LOADED = 2
private const val FAILED = 3

private const val DEFAULT_MAX_STREAMS = 8

// Short sound effects on SoundPool. Each sound is decoded into memory once and played
// on a game-usage stream, so a click starts at once even after the app has been quiet
// for a while (expo-audio's ExoPlayer starts an idle sound on a fresh AudioTrack, and a
// short click can end before that track does).
class ExpoSfxModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw SfxException("no React context")

  // Guards pool, the options below and `loading`.
  private val lock = Any()
  @Volatile private var pool: SoundPool? = null
  private var maxStreams = DEFAULT_MAX_STREAMS
  private var respectRingerMode = true
  // Sounds still decoding, by sound id, completed with SoundPool's load status.
  private val loading = HashMap<Int, CompletableDeferred<Int>>()
  // Loaded sounds, by sound id.
  private val sounds = ConcurrentHashMap<Int, LoadedSound>()

  // The ringer mode, kept current by a receiver rather than asked for on every play.
  @Volatile private var ringerMode = AudioManager.RINGER_MODE_NORMAL
  private var ringerReceiver: BroadcastReceiver? = null

  // A sound and the streams it last started, oldest first, so it can be held to its own
  // voice limit. SoundPool does not say when a stream ends; stopping one that already
  // ended does nothing.
  private class LoadedSound(val maxVoices: Int) {
    val streams = ArrayDeque<Int>()
  }

  // Builds the pool on first use, with the options configure() left. Call under `lock`.
  private fun poolLocked(): SoundPool {
    pool?.let { return it }
    val attributes = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_GAME)
      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()
    val p = SoundPool.Builder()
      .setMaxStreams(maxStreams)
      .setAudioAttributes(attributes)
      .build()
    p.setOnLoadCompleteListener { _, soundId, status ->
      synchronized(lock) { loading.remove(soundId) }?.complete(status)
    }
    if (respectRingerMode) watchRingerMode()
    pool = p
    return p
  }

  private fun watchRingerMode() {
    val ctx = context
    val audio = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    ringerMode = audio.ringerMode
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(c: Context, intent: Intent) {
        ringerMode = intent.getIntExtra(AudioManager.EXTRA_RINGER_MODE, audio.ringerMode)
      }
    }
    ctx.registerReceiver(receiver, IntentFilter(AudioManager.RINGER_MODE_CHANGED_ACTION))
    ringerReceiver = receiver
  }

  override fun definition() = ModuleDefinition {
    Name("ExpoSfx")

    Events("onError")

    // Returns false once the pool is built: its stream count cannot change after that.
    Function("configure") { maxVoices: Int, respectRinger: Boolean, _: String ->
      synchronized(lock) {
        if (pool != null) return@Function false
        maxStreams = maxVoices
        respectRingerMode = respectRinger
        true
      }
    }

    // Decodes the sound at `uri` (a file:// URI) and returns its id once it can be played.
    AsyncFunction("load") Coroutine { uri: String, maxVoices: Int ->
      val path = Uri.parse(uri).path ?: throw SfxException("no file path in $uri")
      val done = CompletableDeferred<Int>()
      // The listener can fire before load() returns, so the id is registered under the
      // lock the listener also takes.
      val (p, soundId) = synchronized(lock) {
        val p = poolLocked()
        p to p.load(path, 1).also { id -> if (id != 0) loading[id] = done }
      }
      if (soundId == 0) throw SfxException("SoundPool could not open $uri")
      val status = done.await()
      if (status != 0) {
        p.unload(soundId)
        throw SfxException("SoundPool failed to decode $uri (status $status)")
      }
      sounds[soundId] = LoadedSound(maxVoices)
      soundId
    }

    AsyncFunction("unload") { id: Int ->
      sounds.remove(id)
      synchronized(lock) { pool?.unload(id) }
      Unit
    }

    AsyncFunction("unloadAll") {
      synchronized(lock) {
        val p = pool
        for (id in sounds.keys) p?.unload(id)
        sounds.clear()
      }
      Unit
    }

    // Plays a loaded sound. Synchronous, so the sound starts from the touch that asked
    // for it. Returns a status instead of throwing.
    Function("play") { id: Int, volume: Double, pan: Double ->
      val p = pool ?: return@Function NOT_LOADED
      val sound = sounds[id] ?: return@Function NOT_LOADED
      if (respectRingerMode && ringerMode != AudioManager.RINGER_MODE_NORMAL) {
        return@Function SILENCED
      }
      // Balance pan: the far side is turned down, the near side stays at full volume.
      val v = volume.toFloat().coerceIn(0f, 1f)
      val pn = pan.toFloat().coerceIn(-1f, 1f)
      val left = v * minOf(1f, 1f - pn)
      val right = v * minOf(1f, 1f + pn)
      synchronized(sound) {
        if (sound.maxVoices > 0 && sound.streams.size >= sound.maxVoices) {
          p.stop(sound.streams.removeFirst())
        }
        // Equal priorities, so past the stream limit SoundPool stops the oldest stream.
        val stream = p.play(id, left, right, 1, 0, 1f)
        if (stream == 0) return@Function FAILED
        if (sound.maxVoices > 0) sound.streams.addLast(stream)
      }
      STARTED
    }

    Function("getDiagnostics") {
      mapOf(
        "platform" to "android",
        "started" to (pool != null),
        "maxVoices" to maxStreams,
        "loadedSounds" to sounds.size,
        "ringerMode" to ringerMode,
      )
    }

    // Nothing happens on background: effects are at most a couple of seconds long and
    // finish on their own.

    OnDestroy {
      ringerReceiver?.let { r ->
        try {
          appContext.reactContext?.unregisterReceiver(r)
        } catch (e: IllegalArgumentException) {
          Log.w("ExpoSfx", "could not unregister the ringer mode receiver", e)
        }
      }
      ringerReceiver = null
      synchronized(lock) {
        pool?.release()
        pool = null
        loading.values.forEach { it.cancel() }
        loading.clear()
      }
      sounds.clear()
    }
  }
}

internal class SfxException(message: String) : CodedException("ERR_EXPO_SFX", message, null)
