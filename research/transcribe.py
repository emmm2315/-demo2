"""Optional CPU-only speech worker. Does not download models at runtime."""

if __name__ == "__main__":
    import json
    import sys
    from pathlib import Path

    folder, model_dir, audio, output = sys.argv[1:]
    sys.path.insert(0, folder)
    import wave

    import numpy as np
    from faster_whisper import WhisperModel

    model = WhisperModel(
        model_dir, device="cpu", compute_type="int8", cpu_threads=4, local_files_only=True
    )
    # The parent has already decoded the container. Consume only the 16 kHz
    # mono PCM stream, independent of PyAV's container API version.
    with wave.open(audio, "rb") as wav:
        if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, 16000):
            raise ValueError("unsupported PCM")
        samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768
    segments, _ = model.transcribe(
        samples, beam_size=1, vad_filter=True, condition_on_previous_text=False
    )
    result = [{"at": int(s.start), "text": s.text.strip()} for s in segments if s.text.strip()]
    Path(output).write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
