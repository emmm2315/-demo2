"""On-device face and pose observations. No identity, gaze, emotion or confidence scoring."""

import concurrent.futures
import json
import math
import sys
from pathlib import Path


def ranges(samples, interval_ms=950):
    max_gap = max(1400, interval_ms + 450)
    groups = []
    for t, kind in samples:
        if groups and groups[-1]["kind"] == kind and t - groups[-1]["to"] <= max_gap:
            groups[-1]["to"] = t
        else:
            groups.append({"kind": kind, "from": t, "to": t})
    return [g for g in groups if g["kind"] not in ("normal", "group") and g["to"] - g["from"] >= 5000]


def point(landmarks, index):
    try:
        item = landmarks[index]
        x, y = float(item.x), float(item.y)
        visibility = float(getattr(item, "visibility", 1.0))
    except (IndexError, TypeError, ValueError, AttributeError):
        return None
    if not math.isfinite(x) or not math.isfinite(y) or visibility < 0.55:
        return None
    return x, y


def midpoint(a, b):
    return ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) if a and b else None


def distance(a, b):
    return math.hypot(a[0] - b[0], a[1] - b[1])


def pose_state(landmarks):
    """Conservative 2D framing and posture cues from MediaPipe's 33 landmarks."""
    left_shoulder, right_shoulder = point(landmarks, 11), point(landmarks, 12)
    shoulders = midpoint(left_shoulder, right_shoulder)
    if not shoulders:
        return "framing"
    width = distance(left_shoulder, right_shoulder)
    if width < 0.045:
        return "framing"
    left_hip, right_hip = point(landmarks, 23), point(landmarks, 24)
    hips = midpoint(left_hip, right_hip)
    torso = distance(shoulders, hips) if hips else width * 1.7
    if torso < 0.04:
        return "framing"
    nose = point(landmarks, 0)
    if nose:
        for wrist_index in (15, 16):
            wrist = point(landmarks, wrist_index)
            if wrist and distance(wrist, nose) < max(0.045, torso * 0.30):
                return "hand_face"
        if nose[1] > shoulders[1] - torso * 0.12:
            return "down"
    if abs(left_shoulder[1] - right_shoulder[1]) > width * 0.55:
        return "lean"
    if hips and abs(shoulders[0] - hips[0]) > torso * 0.48:
        return "lean"
    return "normal"


def face_angles(matrix):
    pitch = math.degrees(math.atan2(float(matrix[2][1]), float(matrix[2][2])))
    yaw = math.degrees(math.atan2(-float(matrix[2][0]), math.hypot(float(matrix[2][1]), float(matrix[2][2]))))
    roll = math.degrees(math.atan2(float(matrix[1][0]), float(matrix[0][0])))
    return pitch, yaw, roll


def frame_state(poses, mats):
    if len(mats) > 1 or len(poses) > 1:
        return "group"
    state = pose_state(poses[0]) if poses else "unclear"
    if state in ("normal", "unclear") and mats:
        pitch, yaw, roll = face_angles(mats[0])
        if abs(roll) > 22:
            return "tilt"
        if abs(yaw) > 30:
            return "away"
        if abs(pitch) > 25:
            return "down"
    return state


def run(path, *, interval_ms=None, parallel=None, vision_dir=None):
    if interval_ms is None or parallel is None:
        try:
            import booth

            limits = booth.device_profile()["limits"]
        except Exception:  # noqa: BLE001 - isolated script execution has no project imports
            limits = {"vision_interval_ms": 950, "vision_parallel": True}
    step = interval_ms if interval_ms is not None else limits["vision_interval_ms"]
    use_parallel = parallel if parallel is not None else limits["vision_parallel"]
    step = max(50, int(step))
    use_parallel = bool(use_parallel)
    root = Path(__file__).resolve().parent
    if str(root) not in sys.path:
        sys.path.insert(0, str(root))
    if vision_dir is None and __name__ == "__main__" and len(sys.argv) > 3:
        vision_dir = sys.argv[3]
    if vision_dir is None:
        try:
            import paths

            vision_dir = paths.vision_dir()
        except ImportError:
            vision_dir = root / ".vision"
    base = Path(vision_dir)
    sys.path.insert(0, str(base))
    import av
    import mediapipe as mp

    face_cfg = mp.tasks.vision.FaceLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(model_asset_buffer=(base / "face_landmarker.task").read_bytes()),
        num_faces=4,
        min_face_detection_confidence=0.65,
        min_face_presence_confidence=0.65,
        output_facial_transformation_matrixes=True,
    )
    pose_cfg = mp.tasks.vision.PoseLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(model_asset_buffer=(base / "pose_landmarker_lite.task").read_bytes()),
        num_poses=4,
        min_pose_detection_confidence=0.6,
        min_pose_presence_confidence=0.6,
    )
    samples = []
    cursor = 0
    with (
        mp.tasks.vision.FaceLandmarker.create_from_options(face_cfg) as face_model,
        mp.tasks.vision.PoseLandmarker.create_from_options(pose_cfg) as pose_model,
        av.open(path) as stream,
    ):
        pool = concurrent.futures.ThreadPoolExecutor(max_workers=2) if use_parallel else None
        try:
            if not stream.streams.video:
                return {"skipped": "此场没有摄像画面。", "interval_ms": step, "parallel": use_parallel}
            for frame in stream.decode(video=0):
                if frame.time is None or frame.time * 1000 < cursor:
                    continue
                t = round(frame.time * 1000)
                cursor = t + step
                if len(samples) >= 3600:
                    break
                picture = mp.Image(image_format=mp.ImageFormat.SRGB, data=frame.to_ndarray(format="rgb24"))
                if pool:
                    face = pool.submit(face_model.detect, picture)
                    pose = pool.submit(pose_model.detect, picture)
                    face_result, pose_result = face.result(), pose.result()
                else:
                    face_result = face_model.detect(picture)
                    pose_result = pose_model.detect(picture)
                mats = face_result.facial_transformation_matrixes
                poses = pose_result.pose_landmarks
                state = frame_state(poses, mats)
                samples.append((t, state))
        finally:
            if pool:
                pool.shutdown()
    return {
        "samples": len(samples),
        "to": samples[-1][0] if samples else 0,
        "ranges": ranges(samples, step)[:40],
        "multi": sum(x == "group" for _, x in samples),
        "pose": True,
        "interval_ms": step,
        "parallel": use_parallel,
    }


if __name__ == "__main__":
    options = {}
    if len(sys.argv) >= 6:
        options = {"interval_ms": int(sys.argv[4]), "parallel": sys.argv[5] == "1"}
    Path(sys.argv[2]).write_text(json.dumps(run(sys.argv[1], **options), ensure_ascii=False), encoding="utf8")
