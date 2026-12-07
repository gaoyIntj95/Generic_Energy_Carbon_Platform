"""Local CPU predictor for the budget engineering review. Start with python service.py."""
import hashlib
import math
import os
import threading
import time
from collections import OrderedDict
from datetime import date
from pathlib import Path

import psutil
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

ROOT = Path(__file__).resolve().parents[2]
WEIGHTS = ROOT / ".local" / "chronos-2"
REVISION = "29ec3766d36d6f73f0696f85560a422f50e8498c"
WEIGHT_SHA = "ddcda3c7508bf2528087723e98a20707cc04b7f370ae275a9fd88078ddba4f42"
CONFIG_SHA = "ef1143bfdc9c0376d9a056eefca46cb4b1ec3d0ffacd541ff56feb40fb708031"
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
app = FastAPI(title="预算月度预测验证")
process = psutil.Process()
lock = threading.Lock()
pipeline = None
cache = OrderedDict()
measurements = {"loads": 0, "inferences": 0, "hits": 0}
LEVELS = [0.1, 0.5, 0.9]


def month_offset(start, n):
    ordinal = start.year * 12 + start.month - 1 + n
    return date(ordinal // 12, ordinal % 12 + 1, 1)


class Prediction(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    data_version: str = Field(min_length=1, max_length=200)
    series: str = Field(min_length=1, max_length=120)
    unit: str = Field(min_length=1, max_length=30)
    months: list[date] = Field(min_length=3, max_length=8192)
    target: list[float] = Field(min_length=3, max_length=8192)
    horizon: int = Field(ge=1, le=12)
    production: list[float] | None = Field(default=None, max_length=8192)
    plan: list[float] | None = Field(default=None, max_length=12)

    @model_validator(mode="after")
    def aligned(self):
        if len(self.months) != len(self.target) or any(x < 0 for x in self.target):
            raise ValueError("月度历史目标须完整、非负")
        if any(m != month_offset(self.months[0], i) for i, m in enumerate(self.months)):
            raise ValueError("历史月份须连续，使用每月一日")
        if (self.production is None) != (self.plan is None):
            raise ValueError("条件预测须同时提供历史产量及未来计划")
        if self.plan is not None:
            if len(self.plan) != self.horizon or len(self.production) != len(self.target):
                raise ValueError("产量与预测月份未对齐")
            if min(self.production) < 0 or min(self.plan) <= 0 or max(self.production) <= 0:
                raise ValueError("停产或缺少生产依据时须核查基础用能")
        return self


def load_pipeline():
    global pipeline
    if pipeline is not None:
        return pipeline
    start = time.perf_counter()
    measurements["before_load_rss"] = process.memory_info().rss
    for filename, checksum in [("model.safetensors", WEIGHT_SHA), ("config.json", CONFIG_SHA)]:
        with (WEIGHTS / filename).open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != checksum:
                raise ValueError("模型文件校验失败")
    import torch
    from chronos import Chronos2Pipeline
    torch.set_num_threads(2)
    model = Chronos2Pipeline.from_pretrained(str(WEIGHTS), device_map="cpu",
                                              torch_dtype=torch.float32, local_files_only=True)
    model.model.eval()
    param = next(model.model.parameters())
    if param.device.type != "cpu" or param.dtype != torch.float32 or torch.version.cuda is not None:
        raise ValueError("当前验证要求 CPU 版 PyTorch 和 FP32 权重")
    pipeline = model
    measurements.update(loads=1, after_load_rss=process.memory_info().rss,
                        load_seconds=time.perf_counter() - start, torch=torch.__version__,
                        device=param.device.type, dtype=str(param.dtype))
    return pipeline


def validate_output(values, horizon):
    if len(values) != horizon or any(len(row) != 3 or
            not all(math.isfinite(v) for v in row) or not 0 <= row[0] <= row[1] <= row[2] for row in values):
        raise ValueError("月度预测值无效")


@app.get("/health")
def health():
    return {**measurements, "pid": process.pid, "rss": process.memory_info().rss, "cache_entries": len(cache)}


@app.post("/api/v1/predict")
def predict(request: Prediction):
    key = hashlib.sha256((REVISION + request.model_dump_json()).encode()).hexdigest()
    with lock:
        if key in cache:
            measurements["hits"] += 1
            cache.move_to_end(key)
            return {**cache[key], "cached": True}
        try:
            model = load_pipeline()
            import numpy as np
            import torch
            task = {"target": np.array(request.target, dtype=np.float32)}
            if request.plan is not None:
                task["past_covariates"] = {"production": np.array(request.production, dtype=np.float32)}
                task["future_covariates"] = {"production": np.array(request.plan, dtype=np.float32)}
            start = time.perf_counter()
            with torch.inference_mode():
                quantiles, _ = model.predict_quantiles([task], prediction_length=request.horizon, quantile_levels=LEVELS)
            values = quantiles[0][0].tolist()
            validate_output(values, request.horizon)
            result = {"model": "amazon/chronos-2", "revision": REVISION, "run_id": key,
                      "series": request.series, "unit": request.unit, "data_version": request.data_version,
                      "months": [month_offset(request.months[-1], i + 1).isoformat() for i in range(request.horizon)],
                      "forecast": {name: [r[i] for r in values] for i, name in enumerate(["p10", "p50", "p90"])},
                      "inference_seconds": time.perf_counter() - start, "annual_interval": None}
        except (OSError, ValueError, RuntimeError, ImportError) as exc:
            raise HTTPException(503, "本次模型预测不可用，请核查权重、环境及预测依据") from exc
        measurements["inferences"] += 1
        cache[key] = result
        if len(cache) > 64:
            cache.popitem(last=False)
        return {**result, "cached": False}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8124, workers=1)
