from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import threading
import time
from datetime import datetime

import booth


ROOT = Path(__file__).resolve().parent

NODE_BIGINT_BENCHMARK = r"""
const auditModule = await import(process.env.AUDIT_MODULE);
const auditPaired = auditModule.auditPaired ?? auditModule.audit?.auditPaired ?? auditModule.audit;
if (typeof auditPaired !== "function") throw new TypeError("audit.mjs 未导出配对审计函数");
const results = [];
for (const count of [1000, 5000]) {
  const rows = [];
  for (let index = 0; index < count; index += 1) {
    const left = ((index * 37 + 11) % 100 + 1) / 10;
    const right = ((index * 53 + 7) % 100 + 1) / 10;
    rows.push(`${index + 1},${left.toFixed(1)},${right.toFixed(1)}`);
  }
  const started = performance.now();
  auditPaired(rows.join("\n"), "95");
  const elapsed = performance.now() - started;
  results.push({ pairs: count, elapsed_ms: Math.round(elapsed * 100) / 100 });
}
console.log(JSON.stringify(results));
"""


def _measure_bigint() -> list[dict]:
    environment = dict(os.environ)
    environment["AUDIT_MODULE"] = (ROOT / "audit.mjs").as_uri()
    node = (os.getenv("DAL_NODE") or "").strip() or shutil.which("node")
    if not node:
        raise RuntimeError("未找到 Node.js，请安装 Node 22 或更高版本后重试。")
    try:
        completed = subprocess.run(
            [node, "--input-type=module", "-e", NODE_BIGINT_BENCHMARK],
            cwd=ROOT,
            env=environment,
            check=True,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=120,
        )
    except subprocess.CalledProcessError as error:
        raise RuntimeError(f"Node 基准执行失败：{error.stderr.strip()}") from error
    lines = completed.stdout.strip().splitlines()
    if not lines:
        detail = completed.stderr.strip() or "Node 未返回基准数据，请检查 DAL_NODE 或本机 Node.js 安装。"
        raise RuntimeError(detail)
    return json.loads(lines[-1])


def _simulated_inference(model: str) -> bytes:
    result = model.encode("utf-8")
    for round_number in range(8):
        result = hashlib.pbkdf2_hmac(
            "sha256",
            result,
            f"edge-vision-{round_number}".encode("ascii"),
            20000,
        )
    return result


def _measure_vision() -> dict:
    started = time.perf_counter()
    _simulated_inference("pose")
    _simulated_inference("shot")
    serial_ms = (time.perf_counter() - started) * 1000

    started = time.perf_counter()
    threads = [
        threading.Thread(target=_simulated_inference, args=(model,))
        for model in ("pose", "shot")
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    parallel_ms = (time.perf_counter() - started) * 1000
    return {
        "threads": 2,
        "serial_ms": round(serial_ms, 2),
        "parallel_ms": round(parallel_ms, 2),
        "speedup": round(serial_ms / parallel_ms, 2) if parallel_ms else 0.0,
    }


def run_benchmark() -> dict:
    inventory = booth.engine_inventory()
    return {
        "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "profile": inventory["profile"],
        "inventory": inventory,
        "bigint": _measure_bigint(),
        "vision": _measure_vision(),
    }


def _display(value) -> str:
    if isinstance(value, bool):
        return "是" if value else "否"
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return str(value).replace("|", "\\|").replace("\n", " ")


def format_markdown(report: dict) -> str:
    profile = report["profile"]
    limits = profile.get("limits", {})
    lines = [
        "# 端侧硬件性能基准报告",
        "",
        f"测量时间：{report.get('generated_at', '-')}",
        "",
        "## 本机硬件画像与自动档位",
        "",
        "| 指标 | 实测结果 |",
        "| --- | --- |",
        f"| CPU 核数 | {profile.get('cpu_cores', '-')} 核 |",
        f"| 内存 | {profile.get('ram_gb', '-')} GB |",
        f"| GPU 可用 | {_display(profile.get('gpu', False))} |",
        f"| 自动性能档位 | {profile.get('label', '-')}（{profile.get('tier', '-')}） |",
        f"| OCR 并发 / 最大页数 | {limits.get('ocr_workers', '-')} / {limits.get('ocr_max_pages', '-')} |",
        f"| 视觉帧间隔 / 双模型并行 | {limits.get('vision_interval_ms', '-')} ms / {_display(limits.get('vision_parallel', False))} |",
        f"| 同步并发数 | {limits.get('sync_concurrency', '-')} |",
        "",
        "## BigInt 配对敏感性复算",
        "",
        "| 合成配对数据量 | auditPaired 实测耗时（ms） | 每千对耗时（ms） |",
        "| ---: | ---: | ---: |",
    ]
    for row in report["bigint"]:
        pairs = row["pairs"]
        elapsed = row["elapsed_ms"]
        lines.append(f"| {pairs:,} 对 | {elapsed:.2f} | {elapsed / pairs * 1000:.2f} |")

    vision = report["vision"]
    lines.extend(
        [
            "",
            "## 端侧视觉双模型帧内并行",
            "",
            "| 工作线程 | 串行耗时（ms） | 双线程并行耗时（ms） | 并行加速比 |",
            "| ---: | ---: | ---: | ---: |",
            f"| {vision['threads']} | {vision['serial_ms']:.2f} | {vision['parallel_ms']:.2f} | {vision['speedup']:.2f}× |",
            "",
            "## 端侧存储与引擎清单",
            "",
            "| 引擎 | 本机目录 | 已装体积（MB） | 就绪 |",
            "| --- | --- | ---: | --- |",
        ]
    )
    for engine in report["inventory"]["engines"]:
        lines.append(
            f"| {engine['name']} | `{_display(engine['path'])}` | {engine['size_mb']:.1f} | {_display(engine.get('ready', False))} |"
        )
    storage = report["inventory"].get("storage", {})
    lines.extend(["", "### 存储隔离摘要", "", "| 项目 | 数值 |", "| --- | --- |"])
    for key, value in storage.items():
        lines.append(f"| {_display(key)} | {_display(value)} |")
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="生成端侧硬件性能 Markdown 基准报告")
    parser.add_argument("--out", type=Path, default=Path("benchmark-report.md"))
    args = parser.parse_args()
    markdown = format_markdown(run_benchmark())
    args.out.write_text(markdown, encoding="utf-8")
    print(markdown)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
