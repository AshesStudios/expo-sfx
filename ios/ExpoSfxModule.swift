import ExpoModulesCore

public class ExpoSfxModule: Module {
  private let player = SfxPlayer()

  public func definition() -> ModuleDefinition {
    Name("ExpoSfx")

    Events("onError")

    OnCreate { [weak self] in
      self?.player.onError = { [weak self] code, message in
        self?.sendEvent("onError", ["code": code, "message": message])
      }
    }

    // Returns false once the engine is built: the voice count is fixed from then on.
    Function("configure") { (maxVoices: Int, _: Bool, iosAudioSession: String) -> Bool in
      return self.player.configure(maxVoices: maxVoices, sessionOption: iosAudioSession)
    }

    // Decodes the file at `uri` (a file:// URI) and returns its id.
    AsyncFunction("load") { (uri: String, maxVoices: Int) throws -> Int in
      return try self.player.load(uri: uri, maxVoices: maxVoices)
    }

    AsyncFunction("unload") { (id: Int) in
      self.player.unload(id: id)
    }

    AsyncFunction("unloadAll") {
      self.player.unloadAll()
    }

    // Synchronous, so the sound starts from the touch that asked for it. Returns a
    // status instead of throwing.
    Function("play") { (id: Int, volume: Double, pan: Double) -> Int in
      return self.player.play(id: id, volume: Float(volume), pan: Float(pan))
    }

    Function("getDiagnostics") { () -> [String: Any] in
      return self.player.diagnostics()
    }

    OnAppEntersBackground {
      self.player.enterBackground()
    }

    OnAppBecomesActive {
      self.player.becomeActive()
    }

    OnDestroy {
      self.player.shutdown()
    }
  }
}
