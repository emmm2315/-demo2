"""Local speech worker for the defence timeline. Takes 16 kHz mono PCM only."""

from __future__ import annotations

import json
import sys
import wave
from pathlib import Path


def utterances(segments):
    """Break long Whisper segments on actual gaps and sentence boundaries, retaining milliseconds."""
    for segment in segments:
        words = list(segment.words or [])
        if not words or "".join(w.word for w in words).strip() != segment.text.strip():
            if segment.text.strip():
                yield {
                    "at": round(float(segment.start), 3),
                    "end": round(float(segment.end), 3),
                    "text": segment.text.strip(),
                }
            continue

        def pack(section):
            return {
                "at": round(float(section[0].start), 3),
                "end": round(float(section[-1].end), 3),
                "text": "".join(w.word for w in section).strip(),
                "pieces": [
                    {"at": round(float(w.start), 3), "end": round(float(w.end), 3), "text": w.word}
                    for w in section
                ],
            }

        chunk = []
        start = words[0].start
        last = start
        for w in words:
            if chunk and (
                w.start - last > 0.48
                or w.start - start > 9
                or chunk[-1].word.rstrip().endswith(("。", "？", "！", "?", "!"))
            ):
                yield pack(chunk)
                start, chunk = w.start, []
            chunk.append(w)
            last = w.end
        if chunk:
            yield pack(chunk)


def run(folder, model_dir, audio, output):
    sys.path.insert(0, folder)
    import numpy as np
    from faster_whisper import WhisperModel

    with wave.open(audio, "rb") as wav:
        if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, 16000):
            raise ValueError("unsupported audio")
        samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768
    model = WhisperModel(
        model_dir, device="cpu", compute_type="int8", cpu_threads=4, local_files_only=True
    )
    # No sample script or project text in the prompt. Do not infer speech from a slide.
    segments, _ = model.transcribe(
        samples, beam_size=3, vad_filter=True, word_timestamps=True, condition_on_previous_text=False
    )
    Path(output).write_text(json.dumps(list(utterances(segments)), ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    run(*sys.argv[1:])
