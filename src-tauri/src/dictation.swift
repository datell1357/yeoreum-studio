import Foundation
import AVFoundation
import Speech

// Tauri holds the event channel. Never send audio, file paths or OS error text.
typealias VoiceSink = @convention(c) (UInt64, Int32, UnsafePointer<CChar>, Float) -> Void

@MainActor
private final class Utterance {
    static var current: Utterance?
    let id: UInt64
    let sink: VoiceSink
    var input: VoiceInput?

    init(_ id: UInt64, _ sink: @escaping VoiceSink) {
        self.id = id
        self.sink = sink
    }

    func emit(_ event: Int32, _ text: String = "", _ level: Float = 0) {
        guard Self.current === self else { return }
        if event >= 3 { Self.current = nil }
        text.withCString { sink(id, event, $0, level) }
    }

    func cancel() {
        guard Self.current === self else { return }
        Self.current = nil
        if let input, input.isListening { input.cancel() }
    }

    func start() async {
        guard Self.current === self else { return }
        do {
            // Check cancellation between the two OS prompts.
            try await VoiceInput.requestSpeechAuthorization()
            guard Self.current === self else { return }
            let granted = await AVCaptureDevice.requestAccess(for: .audio)
            guard Self.current === self else { return }
            guard granted else { throw VoiceError.microphoneDenied }
            let voice = VoiceInput(locale: Locale(identifier: "ko-KR"))
            guard voice.supportsOnDevice else { throw VoiceError.recognizerUnavailable("ko-KR") }
            voice.wakeWords = [] // A subject's name may itself be "스카이".
            voice.maxDuration = 60
            voice.silenceTimeout = VoiceInput.defaultSilenceTimeout
            input = voice
            try voice.listen(onPartial: { [weak self] text in
                self?.emit(1, text)
            }, onLevel: { [weak self] level in
                DispatchQueue.main.async {
                    self?.emit(2, "", level.isFinite ? min(1, max(0, level)) : 0)
                }
            }, onFinal: { [weak self] outcome in
                switch outcome {
                case .success(let text): self?.emit(3, text)
                case .failure(let error): self?.fail(error)
                }
            })
            emit(0)
        } catch { fail(error) }
    }

    private func fail(_ error: Error) {
        switch error {
        case VoiceError.speechDenied: emit(4, "시스템 설정 → 개인정보 보호 및 보안 → 음성 인식에서 여름스튜디오 허용")
        case VoiceError.microphoneDenied: emit(4, "시스템 설정 → 개인정보 보호 및 보안 → 마이크에서 여름스튜디오 허용")
        case VoiceError.recognizerUnavailable: emit(4, "한국어 기기 내 음성 인식 사용 불가 · 키보드의 받아쓰기 언어 확인")
        case VoiceError.noSpeech: emit(4, "들린 말이 없어요. 다시 말해 주세요.")
        case VoiceError.audio: emit(4, "마이크 입력 장치 확인")
        default: emit(4, "음성 인식 중단 · 다시 시도")
        }
    }
}

@_cdecl("ys_dictate")
func dictate(_ id: UInt64, _ sink: @escaping VoiceSink) {
    DispatchQueue.main.async {
        guard Utterance.current == nil else {
            "다른 채팅에서 음성 입력 중입니다".withCString { sink(id, 4, $0, 0) }
            return
        }
        let current = Utterance(id, sink)
        Utterance.current = current
        Task { await current.start() }
    }
}

@_cdecl("ys_end_dictation")
func endDictation(_ id: UInt64, _ cancel: Bool) {
    DispatchQueue.main.async {
        guard let live = Utterance.current, live.id == id else { return }
        if cancel { live.cancel() }
        else if let input = live.input { input.stop() }
        else { live.emit(4, "마이크 준비 중단") }
    }
}
