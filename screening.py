"""Local frame observations. No speaker identity, gaze or emotion inference."""

import json
import math
import sys
from pathlib import Path


def ranges(samples):
    groups = []
    for t, kind in samples:
        if groups and groups[-1]["kind"] == kind and t - groups[-1]["to"] <= 1400:
            groups[-1]["to"] = t
        else:
            groups.append({"kind": kind, "from": t, "to": t})
    return [g for g in groups if g["kind"] != "normal" and g["to"] - g["from"] >= 5000]


def run(path):
    base = Path(__file__).resolve().parent / ".vision"
    sys.path.insert(0, str(base))
    import av
    import mediapipe as mp

    cfg = mp.tasks.vision.FaceLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(
            model_asset_buffer=(base / "face_landmarker.task").read_bytes()
        ),
        num_faces=4,
        min_face_detection_confidence=0.65,
        min_face_presence_confidence=0.65,
        output_facial_transformation_matrixes=True,
    )
    samples = []
    cursor = 0
    with mp.tasks.vision.FaceLandmarker.create_from_options(cfg) as model, av.open(path) as stream:
        if not stream.streams.video:
            return {"skipped": "此场没有摄像画面。"}
        for frame in stream.decode(video=0):
            if frame.time is None or frame.time * 1000 < cursor:
                continue
            t = round(frame.time * 1000)
            cursor = t + 950
            if len(samples) >= 3600:
                break
            picture = mp.Image(image_format=mp.ImageFormat.SRGB, data=frame.to_ndarray(format="rgb24"))
            result = model.detect(picture)
            mats = result.facial_transformation_matrixes
            if not mats:
                state = "unclear"
            elif len(mats) > 1:
                state = "group"
            else:
                angle = math.degrees(math.atan2(float(mats[0][2, 1]), float(mats[0][2, 2])))
                state = "tilt" if abs(angle) > 25 else "normal"
            samples.append((t, state))
    return {
        "samples": len(samples),
        "to": samples[-1][0] if samples else 0,
        "ranges": [item for item in ranges(samples) if item["kind"] != "group"][:40],
        "multi": sum(x == "group" for _, x in samples),
    }


if __name__ == "__main__":
    Path(sys.argv[2]).write_text(json.dumps(run(sys.argv[1]), ensure_ascii=False), encoding="utf8")
