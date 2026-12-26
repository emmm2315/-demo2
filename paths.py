"""Resolve read-only application resources and writable per-user data."""

import os
import sys
from importlib.machinery import EXTENSION_SUFFIXES
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parent


def deps_dir() -> Path:
    if os.getenv("DAL_DEPS"):
        return Path(os.environ["DAL_DEPS"]).resolve()
    base = APP_ROOT / ".deps"
    tagged = base / f"cp{sys.version_info.major}{sys.version_info.minor}"
    if tagged.is_dir():
        return tagged
    # Preserve existing compatible installations and bundled desktop wheels.
    if any((base / "PIL" / ("_imaging" + suffix)).is_file() for suffix in EXTENSION_SUFFIXES):
        return base
    return tagged


def data_home() -> Path:
    configured = os.getenv("DAL_HOME")
    if configured:
        return Path(configured)
    return Path(os.getenv("LOCALAPPDATA") or Path.home()) / "DalStudio"


def engine_install_dir(name: str) -> Path:
    return data_home() / "engines" / name


def resolve_engine_dir(name: str, marker_check) -> Path:
    target = engine_install_dir(name)
    if marker_check(target):
        return target
    legacy = APP_ROOT / f".{name}"
    if marker_check(legacy):
        return legacy
    return target


def media_ready_at(p: Path) -> bool:
    return bool((p / "faster_whisper").is_dir() or (p / "models").is_dir())


def vision_ready_at(p: Path) -> bool:
    return (
        (p / "face_landmarker.task").is_file()
        and (p / "pose_landmarker_lite.task").is_file()
        and (p / "mediapipe").is_dir()
        and (p / "av").is_dir()
    )


def ocr_ready_at(p: Path) -> bool:
    return (p / "rapidocr_onnxruntime").is_dir() or (p / "rapidocr").is_dir()


def media_dir() -> Path:
    return resolve_engine_dir("media", media_ready_at)


def vision_dir() -> Path:
    return resolve_engine_dir("vision", vision_ready_at)


def ocr_dir() -> Path:
    return resolve_engine_dir("ocr", ocr_ready_at)


def providers_file() -> Path:
    return data_home() / "model-providers.json"


def research_home(app: str = "defense") -> Path:
    configured = os.getenv("RESEARCH_HOME")
    if configured:
        return Path(configured)
    if os.getenv("DAL_HOME"):
        return data_home() / "research"
    legacy = Path(os.getenv("LOCALAPPDATA") or Path.home()) / "LocalResearch"
    if (legacy / f"{app}.sqlite3").exists():
        return legacy
    return data_home() / "research"


def storage_summary() -> dict:
    return {
        "data_home": str(data_home()),
        "media": str(media_dir()),
        "vision": str(vision_dir()),
        "ocr": str(ocr_dir()),
        "readonly_app_root": True,
    }
