import AVFoundation
import ExpoModulesCore
import os

// What play() returns; must match src/PlayStatus.ts.
private let statusStarted = 0
private let statusNotLoaded = 2
private let statusFailed = 3

internal final class SfxException: Exception, @unchecked Sendable {
  private let text: String

  init(_ text: String) {
    self.text = text
    super.init()
  }

  override var reason: String {
    text
  }
}

// A decoded sound in the engine's format.
private final class Sound {
  let buffer: AVAudioPCMBuffer
  let maxVoices: Int

  init(buffer: AVAudioPCMBuffer, maxVoices: Int) {
    self.buffer = buffer
    self.maxVoices = maxVoices
  }
}

// One player node. Whether it is busy is set by play() and cleared by the buffer's
// completion handler, which arrives on another thread, so it has its own small lock.
// Each play bumps the generation, so the handler of a buffer that was cut off (a stolen
// voice) cannot mark the voice idle while its new sound is still playing.
private final class Voice {
  let node = AVAudioPlayerNode()
  // Guarded by the player's lock.
  var soundId = 0
  var startedAt: UInt64 = 0

  private struct State {
    var generation: UInt64 = 0
    var busy = false
  }
  private let state = OSAllocatedUnfairLock(initialState: State())

  var isBusy: Bool {
    state.withLock { $0.busy }
  }

  func begin() -> UInt64 {
    state.withLock { s in
      s.generation += 1
      s.busy = true
      return s.generation
    }
  }

  func finish(_ generation: UInt64) {
    state.withLock { s in
      if s.generation == generation { s.busy = false }
    }
  }

  func reset() {
    state.withLock { s in
      s.generation += 1
      s.busy = false
    }
  }
}

// Sound effects on AVAudioEngine: every sound is decoded once into a buffer in one fixed
// format, and played on a pool of player nodes that stay attached to the main mixer
// while the engine keeps running, so a play is a scheduleBuffer on a running engine.
internal final class SfxPlayer {
  var onError: ((String, String) -> Void)?

  // Every buffer is converted to this format and every node is connected with it. The
  // mixer converts to the hardware rate, so a route change (which can change that rate)
  // leaves buffers and connections valid.
  private let format = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 2)!

  // Guards all the state below.
  private let lock = NSLock()
  private var engine: AVAudioEngine?
  private var voices: [Voice] = []
  private var sounds: [Int: Sound] = [:]
  private var nextId = 1
  private var maxVoices = 8
  private var sessionOption = "none"
  private var tick: UInt64 = 0
  private var startedOnce = false
  private var restarts = 0
  private var inBackground = false
  // Set while a call or Siri holds the audio: the watchdog does not fight it.
  private var interrupted = false
  // Whether the last start failed, so a failure streak is reported once.
  private var startFailing = false
  private var watchdog: DispatchSourceTimer?
  // The last engine events, newest last, for diagnostics.
  private var events: [String] = []
  private let createdAt = CACurrentMediaTime()

  // Records an engine event. Call under `lock`.
  private func noteLocked(_ event: String) {
    let ms = Int((CACurrentMediaTime() - createdAt) * 1000)
    events.append("\(ms) \(event)")
    if events.count > 30 { events.removeFirst(events.count - 30) }
  }
  private var engineObserver: NSObjectProtocol?
  private var sessionObservers: [NSObjectProtocol] = []

  // Notifications are handled here, one at a time, off the thread that delivered them.
  private let queue = DispatchQueue(label: "expo.modules.sfx")

  private func report(_ code: String, _ message: String) {
    queue.async { [weak self] in self?.onError?(code, message) }
  }

  // MARK: - API

  func configure(maxVoices: Int, sessionOption: String) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    guard engine == nil else { return false }
    guard ["none", "ambient", "playbackMixWithOthers"].contains(sessionOption) else {
      report("CONFIG", "unknown iosAudioSession '\(sessionOption)'")
      return false
    }
    self.maxVoices = maxVoices
    self.sessionOption = sessionOption
    return true
  }

  func load(uri: String, maxVoices: Int) throws -> Int {
    guard let url = URL(string: uri), url.isFileURL else {
      throw SfxException("not a file URL: \(uri)")
    }
    let buffer: AVAudioPCMBuffer
    do {
      let file = try AVAudioFile(forReading: url)
      guard
        let decoded = AVAudioPCMBuffer(
          pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length))
      else {
        throw SfxException("could not allocate a buffer for \(uri)")
      }
      try file.read(into: decoded)
      buffer = try convert(decoded)
    } catch let e as SfxException {
      throw e
    } catch {
      throw SfxException("could not decode \(uri): \(error.localizedDescription)")
    }

    lock.lock()
    defer { lock.unlock() }
    buildLocked()
    let id = nextId
    nextId += 1
    sounds[id] = Sound(buffer: buffer, maxVoices: maxVoices)
    return id
  }

  func unload(id: Int) {
    lock.lock()
    defer { lock.unlock() }
    sounds.removeValue(forKey: id)
  }

  func unloadAll() {
    lock.lock()
    defer { lock.unlock() }
    sounds.removeAll()
  }

  func play(id: Int, volume: Float, pan: Float) -> Int {
    lock.lock()
    defer { lock.unlock() }
    guard let engine, let sound = sounds[id] else { return statusNotLoaded }
    if !engine.isRunning {
      if inBackground {
        // Paused on purpose when the app went to the background; a play there (the app
        // still running JS) starts it again, as Android would play.
        guard startLocked(reason: "play in the background") else { return statusFailed }
      } else {
        // Something stopped the engine without a notification this player handles (for
        // example another library deactivating the audio session). Restarting here
        // means this sound pays the engine's start-up time, and is reported.
        guard startLocked(reason: "play found it stopped") else { return statusFailed }
        report("ENGINE", "the audio engine was stopped; restarted it to play")
      }
    }
    guard let voice = pickVoiceLocked(soundId: id, limit: sound.maxVoices) else {
      report("ENGINE", "no voices: none could be connected to the mixer")
      return statusFailed
    }
    tick += 1
    let wasBusy = voice.isBusy
    let generation = voice.begin()
    voice.soundId = id
    voice.startedAt = tick
    let node = voice.node
    // The engine can stop on another thread (a route change) between the check above and
    // these calls, and the node then raises an exception Swift cannot catch.
    let exception = SfxObjC.catching {
      if wasBusy {
        // Unschedules the old buffer; its completion handler sees a newer generation.
        node.stop()
      }
      node.volume = volume
      node.pan = pan
      node.scheduleBuffer(sound.buffer, completionCallbackType: .dataPlayedBack) {
        [weak voice] _ in
        voice?.finish(generation)
      }
      if !node.isPlaying { node.play() }
    }
    if let exception {
      voice.reset()
      report("PLAY_FAILED", "the player node raised \(exception.name.rawValue): \(exception.reason ?? "")")
      return statusFailed
    }
    return statusStarted
  }

  func diagnostics() -> [String: Any] {
    lock.lock()
    defer { lock.unlock() }
    let session = AVAudioSession.sharedInstance()
    var d: [String: Any] = [
      "platform": "ios",
      "started": engine != nil,
      "maxVoices": maxVoices,
      "loadedSounds": sounds.count,
      "engineRestarts": restarts,
      "sessionCategory": session.category.rawValue,
      "outputLatencyMs": (session.outputLatency + session.ioBufferDuration) * 1000,
      "engineEvents": events,
    ]
    if let engine {
      d["engineRunning"] = engine.isRunning
      d["outputSampleRate"] = engine.outputNode.outputFormat(forBus: 0).sampleRate
      // Advances while the engine is really rendering; a second sign of life besides
      // isRunning.
      if let time = engine.mainMixerNode.lastRenderTime, time.isSampleTimeValid {
        d["renderSampleTime"] = time.sampleTime
      }
      d["busyVoices"] = voices.filter { $0.isBusy }.count
    }
    return d
  }

  // The engine is paused in the background: the app may be suspended, and a running
  // engine would keep the audio hardware awake. It starts again when the app is active.
  func enterBackground() {
    lock.lock()
    defer { lock.unlock() }
    inBackground = true
    noteLocked("background")
    stopWatchdogLocked()
    engine?.pause()
  }

  func becomeActive() {
    lock.lock()
    defer { lock.unlock() }
    inBackground = false
    noteLocked("active")
    if engine != nil {
      startLocked(reason: "app became active")
      startWatchdogLocked()
    }
  }

  func shutdown() {
    lock.lock()
    defer { lock.unlock() }
    teardownLocked()
    for o in sessionObservers { NotificationCenter.default.removeObserver(o) }
    sessionObservers.removeAll()
    sounds.removeAll()
  }

  // MARK: - Engine

  // Builds the engine and its voices on the first load.
  private func buildLocked() {
    guard engine == nil else { return }
    applySessionCategory()
    let e = AVAudioEngine()
    var built: [Voice] = []
    for _ in 0..<maxVoices {
      let voice = Voice()
      e.attach(voice.node)
      if #available(iOS 27.0, *) {
        do {
          try e.connectNode(voice.node, to: e.mainMixerNode, format: format)
        } catch {
          report("ENGINE", "could not connect a voice: \(error.localizedDescription)")
          continue
        }
      } else {
        e.connect(voice.node, to: e.mainMixerNode, format: format)
      }
      built.append(voice)
    }
    e.prepare()
    engine = e
    voices = built
    engineObserver = NotificationCenter.default.addObserver(
      forName: .AVAudioEngineConfigurationChange, object: e, queue: nil
    ) { [weak self] _ in
      // Route or hardware format change: the engine has stopped itself. The handler
      // must not tear the engine down, so the restart happens on the queue.
      self?.queue.async {
        self?.withLock { $0.noteLocked("configuration change") }
        self?.restart(reason: "configuration change")
      }
    }
    if sessionObservers.isEmpty { observeSession() }
    startLocked(reason: "first load")
    if !inBackground { startWatchdogLocked() }
  }

  // Another library deactivating the shared audio session (expo-audio does, about
  // 100 ms after its last player stops) stops this engine without any notification.
  // While the app is in the foreground the engine is checked four times a second and
  // started again, so the next tap finds it running instead of paying the start-up
  // time (measured at about 124 ms on an iPhone 16 Pro Max).
  private func startWatchdogLocked() {
    guard watchdog == nil else { return }
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(
      deadline: .now() + .milliseconds(250), repeating: .milliseconds(250),
      leeway: .milliseconds(50))
    timer.setEventHandler { [weak self] in self?.restart(reason: "found stopped") }
    timer.resume()
    watchdog = timer
  }

  private func stopWatchdogLocked() {
    watchdog?.cancel()
    watchdog = nil
  }

  private func observeSession() {
    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    sessionObservers.append(
      center.addObserver(
        forName: AVAudioSession.interruptionNotification, object: session, queue: nil
      ) { [weak self] note in
        guard
          let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
          let type = AVAudioSession.InterruptionType(rawValue: raw)
        else { return }
        self?.queue.async {
          guard let self else { return }
          self.lock.lock()
          self.interrupted = type == .began
          self.noteLocked("interruption \(type == .began ? "began" : "ended")")
          self.lock.unlock()
          // A call or Siri ended. Effects mix with other audio, so the engine restarts
          // whether or not the system suggests resuming.
          if type == .ended { self.restart(reason: "interruption ended") }
        }
      })
    sessionObservers.append(
      center.addObserver(
        forName: AVAudioSession.mediaServicesWereResetNotification, object: session,
        queue: nil
      ) { [weak self] _ in
        self?.queue.async {
          self?.withLock { $0.noteLocked("media services reset") }
          self?.rebuild()
        }
      })
  }

  private func withLock(_ body: (SfxPlayer) -> Void) {
    lock.lock()
    defer { lock.unlock() }
    body(self)
  }

  private func restart(reason: String) {
    lock.lock()
    defer { lock.unlock() }
    guard engine != nil, !inBackground, !interrupted else { return }
    startLocked(reason: reason)
  }

  // Media services were reset: every audio object is invalid. The buffers are plain
  // memory in a fixed format and survive; the engine and its nodes are made anew.
  private func rebuild() {
    lock.lock()
    defer { lock.unlock() }
    guard engine != nil else { return }
    teardownLocked()
    buildLocked()
    if inBackground { engine?.pause() }
  }

  private func teardownLocked() {
    stopWatchdogLocked()
    if let o = engineObserver { NotificationCenter.default.removeObserver(o) }
    engineObserver = nil
    engine?.stop()
    engine = nil
    voices.removeAll()
  }

  // Starts the engine if it is not running. Nodes are stopped first, so a voice whose
  // buffer was cut off by the stop counts as idle and is started again on its next play.
  @discardableResult
  private func startLocked(reason: String) -> Bool {
    guard let engine else { return false }
    if engine.isRunning { return true }
    for voice in voices {
      voice.reset()
      voice.node.stop()
    }
    do {
      try engine.start()
      noteLocked("started (\(reason))")
      if startedOnce { restarts += 1 }
      startedOnce = true
      startFailing = false
      return true
    } catch {
      // The watchdog retries every 250 ms; a failure streak is reported once.
      if !startFailing {
        noteLocked("start failed (\(reason)): \(error.localizedDescription)")
        report(
          "ENGINE", "could not start the audio engine (\(reason)): \(error.localizedDescription)")
      }
      startFailing = true
      return false
    }
  }

  private func pickVoiceLocked(soundId: Int, limit: Int) -> Voice? {
    if limit > 0 {
      let own = voices.filter { $0.soundId == soundId && $0.isBusy }
      if own.count >= limit, let oldest = own.min(by: { $0.startedAt < $1.startedAt }) {
        return oldest
      }
    }
    if let idle = voices.first(where: { !$0.isBusy }) { return idle }
    return voices.min(by: { $0.startedAt < $1.startedAt })
  }

  private func applySessionCategory() {
    let session = AVAudioSession.sharedInstance()
    do {
      switch sessionOption {
      case "ambient":
        try session.setCategory(.ambient)
      case "playbackMixWithOthers":
        try session.setCategory(.playback, options: [.mixWithOthers])
      default:
        break
      }
    } catch {
      report("CONFIG", "could not set the audio session category: \(error.localizedDescription)")
    }
  }

  // MARK: - Decoding

  // Converts a decoded file to the engine's format. A mono sound is resampled as mono
  // and then copied to both channels, so it plays centred.
  private func convert(_ input: AVAudioPCMBuffer) throws -> AVAudioPCMBuffer {
    let inFormat = input.format
    let channels: AVAudioChannelCount = inFormat.channelCount == 1 ? 1 : 2
    guard
      let target = AVAudioFormat(
        standardFormatWithSampleRate: format.sampleRate, channels: channels)
    else {
      throw SfxException("could not make the target format")
    }
    var converted = input
    if inFormat != target {
      guard let converter = AVAudioConverter(from: inFormat, to: target) else {
        throw SfxException("cannot convert from \(inFormat)")
      }
      if inFormat.channelCount > 2 { converter.downmix = true }
      let ratio = target.sampleRate / inFormat.sampleRate
      let capacity = AVAudioFrameCount((Double(input.frameLength) * ratio).rounded(.up)) + 1024
      guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else {
        throw SfxException("could not allocate the converted buffer")
      }
      var fed = false
      var error: NSError?
      let status = converter.convert(to: out, error: &error) { _, inputStatus in
        if fed {
          inputStatus.pointee = .endOfStream
          return nil
        }
        fed = true
        inputStatus.pointee = .haveData
        return input
      }
      if status == .error {
        throw SfxException("conversion failed: \(error?.localizedDescription ?? "unknown")")
      }
      converted = out
    }
    if channels == 2 { return converted }

    let frames = converted.frameLength
    guard
      let stereo = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames),
      let src = converted.floatChannelData?[0],
      let dst = stereo.floatChannelData
    else {
      throw SfxException("could not allocate the stereo buffer")
    }
    stereo.frameLength = frames
    let bytes = Int(frames) * MemoryLayout<Float>.size
    memcpy(dst[0], src, bytes)
    memcpy(dst[1], src, bytes)
    return stereo
  }
}
