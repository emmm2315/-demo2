"""Local SenseVoice and Whisper worker for the defence timeline. Accepts 16 kHz mono PCM."""

from __future__ import annotations

import contextlib
import json
import os
import re
import sys
import wave
from pathlib import Path

HALLUCINATION_ONLY = re.compile(
    r"^(谢谢|感谢)?(大家)?(的)?(观看|收看|收听|聆听)[!！。.,，\s]*$|^字幕(由|君|组|制)|^请不吝点赞"
)


def utterances(segments):
    """Break long Whisper segments on actual gaps and sentence boundaries, retaining milliseconds."""
    import math

    def word_confidence(word):
        probability = getattr(word, "probability", None)
        try:
            probability = float(probability)
        except (TypeError, ValueError):
            return None
        return probability if math.isfinite(probability) and 0 <= probability <= 1 else None

    for segment in segments:
        def segment_confidence():
            avg_logprob = getattr(segment, "avg_logprob", None)
            try:
                avg_logprob = float(avg_logprob)
                if not math.isfinite(avg_logprob):
                    return None
                return round(min(1.0, max(0.0, math.exp(avg_logprob))), 3)
            except (TypeError, ValueError, OverflowError):
                return None

        words = list(segment.words or [])
        if not words or "".join(w.word for w in words).strip() != segment.text.strip():
            if segment.text.strip():
                row = {
                    "at": round(float(segment.start), 3),
                    "end": round(float(segment.end), 3),
                    "text": segment.text.strip(),
                }
                conf = segment_confidence()
                if conf is not None:
                    row["conf"] = conf
                yield row
            continue

        def pack(section):
            row = {
                "at": round(float(section[0].start), 3),
                "end": round(float(section[-1].end), 3),
                "text": "".join(w.word for w in section).strip(),
                "pieces": [
                    {"at": round(float(w.start), 3), "end": round(float(w.end), 3), "text": w.word}
                    for w in section
                ],
            }
            probabilities = [word_confidence(w) for w in section]
            valid = [p for p in probabilities if p is not None]
            conf = round(sum(valid) / len(valid), 3) if valid else segment_confidence()
            if conf is not None:
                row["conf"] = conf
            for piece, probability in zip(row["pieces"], probabilities):
                if probability is not None:
                    piece["conf"] = round(float(probability), 3)
            return row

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


def read_pcm(path):
    import numpy as np

    with wave.open(str(path), "rb") as wav:
        if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, 16000):
            raise ValueError("unsupported audio")
        samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768
    return samples


def condition_audio(samples):
    """Skip digital silence and lift quiet microphone speech without clipping."""
    import numpy as np

    if not len(samples) or len(samples) < 1600:
        return samples, 0.0
    peak = float(np.max(np.abs(samples)))
    rms = float(np.sqrt(np.mean(samples * samples)))
    if peak < 0.005 or rms < 0.0008:
        return samples, rms
    gain = min(6.0, 0.075 / max(rms, 1e-5), 0.85 / max(peak, 1e-5))
    if gain > 1.0:
        samples = samples * gain
    return samples, rms


def trim_to_voice(samples):
    """Cut long leading/trailing non-speech regions before Whisper; return slice and offset in seconds."""
    import numpy as np

    if len(samples) < 640:
        return samples, 0.0
    frame = 320
    count = len(samples) // frame
    if count < 3:
        return samples, 0.0
    windows = samples[: count * frame].reshape(count, frame)
    levels = np.sqrt(np.mean(windows * windows, axis=1))
    floor = float(np.percentile(levels, 20))
    threshold = max(0.0035, floor * 3.5)
    active = np.flatnonzero(levels >= threshold)
    if not len(active):
        return samples[:0], 0.0
    first = max(0, int(active[0]) - 6)
    last = min(count, int(active[-1]) + 8)
    start_sample = first * frame
    end_sample = min(len(samples), last * frame)
    return samples[start_sample:end_sample], start_sample / 16000


def decode_options(language="zh"):
    lang = (language or "zh").strip().lower()
    opts = {
        "beam_size": 5,
        "task": "transcribe",
        "word_timestamps": True,
        "condition_on_previous_text": False,
        "log_prob_threshold": -1.0,
        "no_speech_threshold": 0.6,
        "compression_ratio_threshold": 2.4,
        "temperature": [0.0, 0.2, 0.4, 0.6, 0.8, 1.0],
    }
    if lang and lang != "auto":
        opts["language"] = lang
    return opts


def _collect(model, samples, opts, vad=False):
    segments, _ = model.transcribe(
        samples,
        **opts,
        vad_filter=vad,
    )
    rows = list(utterances(segments))
    return [r for r in rows if r["text"] and not HALLUCINATION_ONLY.match(r["text"].strip())]


def shift_rows(rows, offset):
    if not offset:
        return rows
    for row in rows:
        row["at"] = round(row["at"] + offset, 3)
        row["end"] = round(row.get("end", row["at"]) + offset, 3)
        for piece in row.get("pieces", []):
            piece["at"] = round(piece["at"] + offset, 3)
            piece["end"] = round(piece["end"] + offset, 3)
    return rows


class SenseVoice:
    """One warm recognizer. Keep the model's actual token times and punctuation."""
    def __init__(self, directory):
        import sherpa_onnx

        folder = Path(directory)
        self.engine = sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=str(folder / "model.int8.onnx"), tokens=str(folder / "tokens.txt"),
            num_threads=min(4, os.cpu_count() or 2), language="zh", use_itn=True,
        )

    def decode(self, samples):
        if len(samples) < 2000:
            return []
        samples, rms = condition_audio(samples)
        if rms < 0.001:
            return []
        stream = self.engine.create_stream()
        stream.accept_waveform(16000, samples)
        self.engine.decode_stream(stream)
        return sensevoice_rows(stream.result, len(samples) / 16000)


def sensevoice_rows(result, duration):
    text = result.text.strip()
    if not re.search(r"[a-zA-Z0-9一-鿿]", text):
        return []
    pieces = []
    tokens, times = result.tokens, result.timestamps
    if len(tokens) == len(times) and times:
        for i, token in enumerate(tokens):
            start = max(0.0, min(duration, float(times[i])))
            end = float(times[i + 1]) if i + 1 < len(times) else start + 0.18
            pieces.append({"text": token.replace("▁", " "), "at": round(start, 3),
                           "end": round(min(duration, max(start, end)), 3)})
    if not pieces or "".join(p["text"] for p in pieces).strip().replace(" ", "") != text.replace(" ", ""):
        return [{"at": 0.0, "end": round(duration, 3), "text": text}]
    # No calibrated probability is returned for these tokens. Do not invent one.
    rows, section = [], []
    for piece in pieces:
        section.append(piece)
        if piece["text"].endswith(("。", "！", "？", "!", "?")) or piece is pieces[-1]:
            line = "".join(p["text"] for p in section).strip()
            if line:
                rows.append({"at": section[0]["at"], "end": section[-1]["end"], "text": line, "pieces": section})
            section = []
    return rows


def transcribe_samples(model, samples, language="zh"):
    if isinstance(model, SenseVoice):
        return model.decode(samples)
    samples, offset = trim_to_voice(samples)
    samples, rms = condition_audio(samples)
    duration = len(samples) / 16000
    if not duration or (rms and rms < 0.0008):
        return []
    rows = _collect(model, samples, decode_options(language), False)
    return shift_rows(rows, offset)


def load_model(folder, model_dir):
    sys.path.insert(0, folder)
    if (Path(model_dir) / "model.int8.onnx").is_file():
        return SenseVoice(model_dir)
    from faster_whisper import WhisperModel

    threads = max(2, min(4, os.cpu_count() or 4))
    return WhisperModel(
        model_dir, device="cpu", compute_type="int8", cpu_threads=threads, local_files_only=True
    )


def run(folder, model_dir, audio, output):
    model = load_model(folder, model_dir)
    rows = transcribe_samples(model, read_pcm(audio), os.getenv("DAL_ASR_LANGUAGE", "zh"))
    Path(output).write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")


def serve(folder, model_dir):
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    model = load_model(folder, model_dir)
    protocol_out = sys.stdout
    language = os.getenv("DAL_ASR_LANGUAGE", "zh")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        request = None
        try:
            request = json.loads(line)
            with contextlib.redirect_stdout(sys.stderr):
                rows = transcribe_samples(
                    model, read_pcm(request["path"]), request.get("language") or language
                )
            reply = {"id": request.get("id"), "ok": True, "segments": rows}
        except Exception as exc:  # noqa: BLE001 - return error category without speech content
            reply = {"id": (request or {}).get("id"), "ok": False, "error": type(exc).__name__}
        protocol_out.write(json.dumps(reply) + "\n")
        protocol_out.flush()


if __name__ == "__main__":
    if sys.argv[1] == "--worker":
        serve(sys.argv[2], sys.argv[3])
    else:
        run(*sys.argv[1:])
