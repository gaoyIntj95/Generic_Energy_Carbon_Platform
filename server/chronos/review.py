"""Run the engineering review against one fresh, offline, local server process."""
import hashlib
import json
import os
import platform
import statistics
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from importlib.metadata import distributions
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, ProxyHandler, Request

import psutil

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "outputs/chronos-2-review"
BASE = "http://127.0.0.1:8124"


def call(path, data=None):
    body = None if data is None else json.dumps(data, allow_nan=False).encode()
    request = Request(BASE + path, data=body, headers={"Content-Type": "application/json"})
    with build_opener(ProxyHandler({})).open(request, timeout=120) as response:
        return json.load(response)


def scores(pairs):
    diffs = [value - actual for actual, value in pairs]
    denominator = sum(abs(actual) for actual, _ in pairs)
    return {"n": len(pairs), "mae_tce": statistics.mean(map(abs, diffs)),
            "wape_percent": 100 * sum(map(abs, diffs)) / denominator,
            "mean_bias_tce": statistics.mean(diffs), "bias_percent": 100 * sum(diffs) / denominator}


def run():
    sample_file = OUT / "budget-sample.json"
    sample = json.loads(sample_file.read_text("utf-8"))
    energy = sample["input"]
    end = energy["closedMonths"]
    year = energy["year"]
    target = energy["target"]["value"]
    date_strings = [f"{y}-{m:02}-01" for y in [year - 1, year] for m in range(1, 13)]
    version = hashlib.sha256(sample_file.read_bytes()).hexdigest()
    rss = psutil.Process(call("/health")["pid"])
    trace = []

    def request(series, history, cutoff, **extra):
        payload = {"series": series, "data_version": version + f"/{cutoff}", "unit": "tce",
                   "months": date_strings[:12 + cutoff], "target": history, "horizon": 12 - cutoff, **extra}
        return payload

    def measure(payload):
        before = rss.memory_info().rss
        readings = [before]
        stop = threading.Event()

        def sample_memory():
            while not stop.wait(0.002):
                readings.append(rss.memory_info().rss)
        observer = threading.Thread(target=sample_memory)
        observer.start()
        start = time.perf_counter()
        try:
            result = call("/api/v1/predict", payload)
        finally:
            stop.set()
            observer.join()
        after = rss.memory_info().rss
        readings.append(after)
        trace.append({"series": payload["series"], "cutoff": payload["months"][-1], "cached": result["cached"],
                      "elapsed_seconds": time.perf_counter() - start, "inference_seconds": result["inference_seconds"],
                      "rss_before": before, "rss_peak": max(readings), "rss_after": after,
                      "samples": len(readings), "run_id": result["run_id"]})
        return result

    history = energy["previous"] + energy["actual"][:end]
    current = request("综合能耗", history, end)
    first = measure(current)
    cached = measure(current)
    assert cached["cached"] and first["forecast"] == cached["forecast"]
    duplicate = {**current, "data_version": version + "/parallel"}
    before_parallel = call("/health")
    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(lambda _: call("/api/v1/predict", duplicate), range(2)))
    assert sorted(r["cached"] for r in replies) == [False, True]
    assert call("/health")["inferences"] == before_parallel["inferences"] + 1
    records, pairs, annuals = [], {"model": [], "rule": []}, {"model": [], "rule": []}
    hits = 0
    for fold in sample["folds"]:
        cutoff = fold["cutoff"]
        prior = energy["previous"] + energy["actual"][:cutoff]
        result = measure(request("综合能耗", prior, cutoff))
        q = result["forecast"]
        rules = fold["rule"]
        annual = sum(energy["actual"][:cutoff]) + sum(q["p50"])
        annuals["model"].append(annual)
        annuals["rule"].append(fold["annual"])
        for lead, actual in enumerate(energy["actual"][cutoff:end]):
            pairs["model"].append((actual, q["p50"][lead]))
            pairs["rule"].append((actual, rules[lead]))
            hits += q["p10"][lead] <= actual <= q["p90"][lead]
        records.append({"cutoff": cutoff, "model": result, "rule": rules,
                        "actual_held_out": energy["actual"][cutoff:end], "year_end": annual,
                        "rule_year_end": fold["annual"]})

    previous = {v["id"]: v for v in energy["previousEnergySeries"]}
    series = {}
    for row in energy["energySeries"]:
        hist = previous[row["id"]]["months"] + row["months"][:end]
        series[row["name"]] = measure(request(row["name"], hist, end))
    production = energy["production"]
    historical_prod = production["previous"] + production["actual"][:end]
    reference = [v / sample["referenceIntensity"] for v in sample["folds"][-1]["rule"]]
    conditions = {}
    for name, values in [("reference", reference), ("plus10", sample["productionPlans"][0]["values"]),
                         ("minus10", sample["productionPlans"][1]["values"]), ("low_load", [v * .1 for v in reference])]:
        result = measure({**current, "production": historical_prod, "plan": values})
        annual = sum(energy["actual"][:end]) + sum(result["forecast"]["p50"])
        conditions[name] = {"plan": values, "unit": production["unit"], "result": result,
                            "outside_history": any(v < min(historical_prod) or v > max(historical_prod) for v in values),
                            "year_end": annual, "budget_headroom": target - annual, "execution_percent": 100 * annual / target}

    rejected = []
    for label, patch in [("缺少历史产量", {"plan": reference}), ("停产", {"production": historical_prod, "plan": [0]}),
                         ("缺少月份", {"months": current["months"][:-1]}), ("历史不足", {"target": [1, 2]})]:
        try:
            call("/api/v1/predict", {**current, **patch})
        except HTTPError as exc:
            assert exc.code == 422
            rejected.append(label)
        else:
            raise AssertionError(label)
    for i in range(10):
        repeat = measure({**current, "data_version": version + f"/repeat-{i}"})
        assert repeat["forecast"] == first["forecast"] and not repeat["cached"]
    state = call("/health")
    assert state["loads"] == 1 and state["device"] == "cpu" and state["dtype"] == "torch.float32"
    warm = [v for v in trace[1:] if not v["cached"]]
    env = Path(sys.prefix)
    def file_bytes(root):
        return sum(p.stat().st_size for p in root.rglob("*") if p.is_file())
    log = {"environment": {"platform": platform.platform(), "cpu": platform.processor(),
           "logical_cpus": psutil.cpu_count(), "ram_bytes": psutil.virtual_memory().total,
           "python": sys.version, "packages": {d.metadata["Name"]: d.version for d in distributions()},
           "site_packages_bytes": file_bytes(env / "Lib/site-packages"),
           "venv_bytes": file_bytes(env), "model_bytes": (ROOT / ".local/chronos-2/model.safetensors").stat().st_size},
           "service": state, "latest": first, "cache": {"repeat": cached["cached"], "concurrent_hits": [v["cached"] for v in replies]},
           "folds": records, "metrics": {k: scores(v) for k, v in pairs.items()}, "year_end_revision_mae": {
               k: statistics.mean(abs(b-a) for a,b in zip(v,v[1:])) for k,v in annuals.items()},
           "monthly_interval_hits": hits, "monthly_interval_total": len(pairs["model"]),
           "by_energy": series, "conditions": conditions, "rejected": rejected, "requests": trace,
           "warm_median_seconds": statistics.median(r["elapsed_seconds"] for r in warm),
           "warm_max_sampled_rss": max(r["rss_peak"] for r in warm)}
    (OUT / "local-review.json").write_text(json.dumps(log, ensure_ascii=False, indent=2), "utf-8")
    print("Offline CPU review complete", state, log["metrics"], flush=True)


if __name__ == "__main__":
    log_file = OUT / "service.log"
    with log_file.open("w", encoding="utf-8") as log:
        proc = subprocess.Popen([sys.executable, str(Path(__file__).with_name("service.py"))],
                                stdout=log, stderr=log, env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"})
        try:
            for _ in range(100):
                if proc.poll() is not None:
                    raise RuntimeError("服务启动失败，请查看 service.log")
                try:
                    status = call("/health")
                    if status["pid"] != proc.pid and status["pid"] not in [p.pid for p in psutil.Process(proc.pid).children(recursive=True)]:
                        raise RuntimeError("8124 端口已由其他进程使用")
                    break
                except URLError:
                    time.sleep(.1)
            else:
                raise RuntimeError("未能读取服务状态")
            run()
        finally:
            # Windows virtual-environment launchers can have a separate interpreter child.
            children = psutil.Process(proc.pid).children(recursive=True) if proc.poll() is None else []
            for child in reversed(children):
                child.terminate()
            if proc.poll() is None:
                proc.terminate()
            proc.wait(timeout=10)
