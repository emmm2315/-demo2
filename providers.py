"""Local provider registry and OpenAI-compatible API transport.

Secrets stay in the per-user local settings file. API responses expose metadata only.
"""

from __future__ import annotations

import contextlib
import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.client import HTTPException
from pathlib import Path

from research.sources import public_address


PRESETS = {
    "moonshot": {
        "name": "Kimi / Moonshot",
        "url": "https://api.moonshot.cn/v1/chat/completions",
        "model": "kimi-k3.2-flash",
        "models": ["kimi-k3.2-flash", "kimi-k3.1-pro"],
        "note": "中文长材料、现场问答与 Watch",
    },
    "deepseek": {
        "name": "DeepSeek",
        "url": "https://api.deepseek.com/chat/completions",
        "model": "deepseek-flash",
        "models": ["deepseek-flash", "deepseek-v4-pro"],
        "note": "推理论证、数据口径与连续追问",
    },
    "qwen": {
        "name": "通义千问 / 百炼",
        "url": "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
        "model": "qwen-plus",
        "models": ["qwen-plus", "qwen3.8-max"],
        "note": "中文材料与通用任务；可替换业务空间地址",
    },
    "zhipu": {
        "name": "智谱 GLM",
        "url": "https://open.bigmodel.cn/api/paas/v4/chat/completions",
        "model": "glm-5.3-flash",
        "models": ["glm-5.3-flash", "glm-5.4"],
        "note": "中文问答与结构化 JSON 输出",
    },
    "doubao": {
        "name": "豆包 / 火山方舟",
        "url": "https://ark.cn-beijing.volces.com/api/v3/chat/completions",
        "model": "doubao-seed-2-2-turbo-261215",
        "models": ["doubao-seed-2-2-turbo-261215"],
        "note": "使用方舟 API Key 与已开通的模型 ID",
    },
    "openai": {
        "name": "OpenAI",
        "url": "https://api.openai.com/v1/chat/completions",
        "model": "gpt-4o-mini",
        "models": ["gpt-4o-mini"],
        "note": "OpenAI Chat Completions 兼容接入",
    },
    "custom": {
        "name": "自定义兼容服务",
        "url": "",
        "model": "",
        "models": [],
        "note": "支持本机 Ollama / LM Studio 或 HTTPS 兼容接口",
    },
}


class ProviderError(Exception):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def validate_url(target):
    target = str(target or "").strip()
    remote = urllib.parse.urlsplit(target)
    if (
        not remote.hostname
        or remote.username is not None
        or remote.password is not None
        or remote.query
        or remote.fragment
        or "\\" in target
    ):
        raise ProviderError("接口地址无效，请填写完整的 Chat Completions 地址。")
    if remote.hostname in ("localhost", "127.0.0.1", "::1"):
        if remote.scheme not in ("http", "https"):
            raise ProviderError("本机接口只允许 HTTP 或 HTTPS。")
    elif remote.scheme == "https":
        try:
            public_address(target)
        except (OSError, ValueError):
            raise ProviderError("远程接口必须使用可公开解析的 HTTPS 地址。") from None
    else:
        raise ProviderError("远程接口必须使用 HTTPS；仅本机回环地址允许 HTTP。")
    path = remote.path.rstrip("/")
    if not path or path.endswith(("/v1", "/v3", "/v4")):
        target = target.rstrip("/") + "/chat/completions"
    return target


def normalize(data, existing=None):
    if not isinstance(data, dict):
        raise ProviderError("模型配置格式不正确。")
    preset = str(data.get("preset") or (existing or {}).get("preset") or "custom")
    if preset not in PRESETS:
        raise ProviderError("未知模型服务商。")
    base = PRESETS[preset]
    old = existing or {}
    target = validate_url(data.get("url") or old.get("url") or base["url"])
    selected = str(data.get("model") or old.get("model") or base["model"]).strip()
    secret = str(data.get("key") or "").strip()
    if not secret and old.get("key"):
        # A saved credential is scoped to the normalized endpoint it was saved for.
        if old.get("url") != target:
            raise ProviderError("接口地址已变更，请为新地址重新填写 API Key。")
        secret = old["key"]
    if not 0 < len(selected) <= 120:
        raise ProviderError("请填写可用的模型名称。")
    if not 0 < len(secret) <= 2048 or "\n" in secret or "\r" in secret:
        raise ProviderError("请填写 API Key；本机兼容服务可填写任意非空本地密钥。")
    return {
        "id": preset,
        "preset": preset,
        "name": base["name"],
        "url": target,
        "model": selected,
        "key": secret,
        "host": urllib.parse.urlsplit(target).hostname,
        "updated": time.time(),
    }


def public(row):
    if not row:
        return None
    return {k: v for k, v in row.items() if k != "key"} | {"has_key": bool(row.get("key"))}


def environment_connection():
    secret = os.getenv("LLM_API_KEY", "").strip()
    if not secret:
        return None
    target = os.getenv("LLM_URL", "https://api.openai.com/v1/chat/completions")
    return {
        "id": "environment",
        "preset": "custom",
        "name": "启动环境配置",
        "url": target,
        "model": os.getenv("LLM_MODEL", "gpt-4o-mini"),
        "key": secret,
        "host": urllib.parse.urlsplit(target).hostname,
    }


def chat_completion(connection, messages, *, json_mode=False, timeout=60):
    body = {"model": connection["model"], "messages": messages}
    if json_mode:
        body["response_format"] = {"type": "json_object"}

    def send(payload):
        req = urllib.request.Request(
            connection["url"],
            json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            {"Content-Type": "application/json", "Authorization": "Bearer " + connection["key"]},
        )
        with urllib.request.build_opener(NoRedirect()).open(req, timeout=timeout) as response:
            return json.load(response)["choices"][0]["message"]["content"]

    try:
        try:
            content = send(body)
        except urllib.error.HTTPError as exc:
            if not (json_mode and exc.code == 400):
                raise
            body.pop("response_format", None)
            content = send(body)
        if not isinstance(content, str) or not content.strip():
            raise ProviderError("模型返回了空内容，请检查模型名称与接口兼容性。")
        return content
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            message = "API Key 未通过鉴权，请检查密钥和账号权限。"
        elif exc.code == 404:
            message = "接口或模型不存在，请检查完整地址和模型名称。"
        elif exc.code == 429:
            message = "请求频率或账户额度受限，请稍后重试并检查额度。"
        else:
            message = f"模型服务返回 HTTP {exc.code}，请检查配置与服务状态。"
        raise ProviderError(message) from None
    except (OSError, ValueError, KeyError, IndexError, TypeError, HTTPException):
        raise ProviderError("模型连接失败，请检查网络、接口地址和响应格式。") from None


import paths


class ProviderStore:
    def __init__(self, path=None):
        self.fixed_path = Path(path) if path else None
        self.lock = threading.RLock()

    @property
    def path(self):
        if self.fixed_path:
            return self.fixed_path
        return paths.providers_file()

    def read(self):
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            if isinstance(data.get("providers"), dict) and isinstance(data.get("active"), dict):
                return data
        except (OSError, ValueError):
            pass
        return {"providers": {}, "active": {"training": None, "research": None}}

    def write(self, data):
        target = self.path
        target.parent.mkdir(parents=True, exist_ok=True)
        temp = target.with_suffix(".tmp")
        temp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        with contextlib.suppress(OSError):
            temp.chmod(0o600)
        temp.replace(target)

    def state(self):
        data = self.read()
        return {
            "presets": [
                {"id": key, **{k: v for k, v in value.items() if k != "key"}}
                for key, value in PRESETS.items()
            ],
            "saved": [public(row) for row in data["providers"].values()],
            "active": data["active"],
            "environment": public(environment_connection()),
        }

    def get(self, uid):
        if uid == "environment":
            return environment_connection()
        row = self.read()["providers"].get(str(uid or ""))
        return dict(row) if row else None

    def active(self, purpose):
        if purpose not in ("training", "research"):
            return None
        data = self.read()
        selected = data["active"].get(purpose)
        if selected == "codex":
            return {"id": "codex", "name": "本机 Codex"}
        row = self.get(selected)
        if row:
            return row
        return environment_connection() if purpose == "training" else None

    def save(self, data):
        with self.lock:
            state = self.read()
            preset = str(data.get("preset") or "custom")
            row = normalize(data, state["providers"].get(preset))
            row["created"] = state["providers"].get(preset, {}).get("created", row["updated"])
            state["providers"][preset] = row
            if data.get("use_training"):
                state["active"]["training"] = preset
            if data.get("use_research"):
                state["active"]["research"] = preset
            self.write(state)
            return public(row)

    def select(self, uid, purpose):
        if purpose not in ("training", "research"):
            raise ProviderError("模型用途无效。")
        if uid == "local" and purpose == "training":
            selected = None
        elif uid == "codex" or self.get(uid):
            selected = uid
        else:
            raise ProviderError("这项模型服务尚未配置。")
        with self.lock:
            state = self.read()
            state["active"][purpose] = selected
            self.write(state)
        return self.state()

    def delete(self, uid):
        with self.lock:
            state = self.read()
            if uid not in state["providers"]:
                raise ProviderError("这项模型服务不存在。")
            del state["providers"][uid]
            for purpose in ("training", "research"):
                if state["active"].get(purpose) == uid:
                    state["active"][purpose] = None
            self.write(state)
        return self.state()

    def test(self, data):
        existing = self.get(data.get("id") or data.get("preset")) if isinstance(data, dict) else None
        connection = normalize(data, existing)
        content = chat_completion(
            connection,
            [{"role": "user", "content": "这是连接测试。只回复：连接正常"}],
            timeout=30,
        )
        return {"ok": True, "model": connection["model"], "reply": content[:40]}
