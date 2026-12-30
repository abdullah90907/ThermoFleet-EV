"""Chronos-2 probabilistic 12-hour thermal forecaster with lazy loading and safe offline fallback."""

import logging
import math
import os
import threading
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Tuple

import pandas as pd

logger = logging.getLogger(__name__)

MODEL_NAME = "amazon/chronos-2"
_LOCK = threading.Lock()
_PIPELINE: Any = None
_LOAD_FAILED = False


def _get_pipeline() -> Any:
    """Lazy-load and cache Chronos2Pipeline on CPU; returns None if unavailable."""
    global _PIPELINE, _LOAD_FAILED
    if _PIPELINE is not None:
        return _PIPELINE
    if _LOAD_FAILED or os.getenv("CHRONOS_ENABLED", "true").lower() in ("0", "false", "no"):
        return None

    with _LOCK:
        if _PIPELINE is not None:
            return _PIPELINE
        if _LOAD_FAILED:
            return None
        try:
            from chronos import Chronos2Pipeline

            logger.info("Loading %s on CPU...", MODEL_NAME)
            _PIPELINE = Chronos2Pipeline.from_pretrained(MODEL_NAME, device_map="cpu")
            logger.info("Loaded %s successfully.", MODEL_NAME)
            return _PIPELINE
        except Exception as exc:
            _LOAD_FAILED = True
            logger.warning(
                "Chronos-2 pipeline unavailable (%s). Using statistical quantile fallback.",
                exc,
            )
            return None


def history_records_to_dataframe(
    records: List[Dict[str, Any]], item_id: str = "city_surface_temp"
) -> pd.DataFrame:
    """Convert Open-Meteo hourly history records into a Chronos-compatible DataFrame (last 48h)."""
    recent = records[-48:] if len(records) > 48 else records
    rows = []
    for rec in recent:
        ts_raw = rec.get("timestamp")
        temp = rec.get("temperature_2m")
        if ts_raw is None or temp is None:
            continue
        rows.append(
            {
                "item_id": item_id,
                "timestamp": pd.to_datetime(ts_raw),
                "target": float(temp),
            }
        )
    if not rows:
        now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
        rows = [
            {
                "item_id": item_id,
                "timestamp": pd.Timestamp(now - timedelta(hours=47 - i)),
                "target": 30.0,
            }
            for i in range(48)
        ]
    return pd.DataFrame(rows)


def _fallback_quantile_forecast(
    history_df: pd.DataFrame, prediction_length: int = 12
) -> List[Dict[str, Any]]:
    """Deterministic diurnal quantile fallback when Chronos-2 download/inference is unavailable."""
    targets = history_df["target"].astype(float).tolist()
    timestamps = pd.to_datetime(history_df["timestamp"]).tolist()

    last_temp = targets[-1] if targets else 30.0
    last_ts = timestamps[-1] if timestamps else pd.Timestamp.utcnow()
    # Estimate diurnal amplitude & spread from recent history
    if len(targets) >= 12:
        t_min, t_max = min(targets[-24:]), max(targets[-24:])
        amplitude = max(2.0, min(9.0, (t_max - t_min) / 2.0))
        diffs = [abs(targets[i] - targets[i - 1]) for i in range(1, len(targets))]
        base_spread = max(0.8, min(3.0, sum(diffs) / len(diffs) * 1.1))
    else:
        amplitude = 5.0
        base_spread = 1.5

    forecast: List[Dict[str, Any]] = []
    last_hour = int(last_ts.hour)
    last_curve = math.cos(math.radians((last_hour - 14) * 15))

    for step in range(1, prediction_length + 1):
        fut_ts = last_ts + pd.Timedelta(hours=step)
        fut_hour = int(fut_ts.hour)
        fut_curve = math.cos(math.radians((fut_hour - 14) * 15))
        p50 = round(last_temp + amplitude * (fut_curve - last_curve), 2)
        horizon_spread = round(base_spread * math.sqrt(step / 2.0), 2)
        forecast.append(
            {
                "hour": fut_ts.strftime("%H:%M"),
                "timestamp": fut_ts.isoformat(),
                "p10": round(p50 - horizon_spread, 2),
                "p50": p50,
                "p90": round(p50 + horizon_spread, 2),
            }
        )
    return forecast


def forecast_temperature_12h(
    history_df: pd.DataFrame, prediction_length: int = 12
) -> Tuple[List[Dict[str, Any]], str]:
    """Generate a 12-hour probabilistic temperature forecast using Chronos-2 (p10, p50, p90).

    Returns:
        Tuple of (forecast_points, forecast_source) where forecast_source is 'LIVE' or 'FALLBACK'.
    """
    if history_df is None or history_df.empty:
        history_df = history_records_to_dataframe([])

    pipeline = _get_pipeline()
    if pipeline is not None:
        try:
            pred_df = pipeline.predict_df(
                history_df,
                prediction_length=prediction_length,
                quantile_levels=[0.1, 0.5, 0.9],
                id_column="item_id",
                timestamp_column="timestamp",
                target="target",
            )
            points: List[Dict[str, Any]] = []
            for _, row in pred_df.head(prediction_length).iterrows():
                ts = pd.to_datetime(row["timestamp"])
                p10 = float(row.get("0.1", row.get(0.1, row.get("predictions", 0.0))))
                p50 = float(row.get("0.5", row.get(0.5, row.get("predictions", p10))))
                p90 = float(row.get("0.9", row.get(0.9, row.get("predictions", p50))))
                points.append(
                    {
                        "hour": ts.strftime("%H:%M"),
                        "timestamp": ts.isoformat(),
                        "p10": round(p10, 2),
                        "p50": round(p50, 2),
                        "p90": round(p90, 2),
                    }
                )
            if points:
                return points, "LIVE"
        except Exception as exc:
            logger.warning(
                "Chronos-2 inference failed (%s). Using statistical quantile fallback.",
                exc,
            )

    return _fallback_quantile_forecast(history_df, prediction_length=prediction_length), "FALLBACK"


def backtest_fallback_forecast(
    records: List[Dict[str, Any]],
    prediction_length: int = 12,
    stride: int = 4,
) -> Dict[str, Any]:
    """Walk-forward backtest of the diurnal quantile fallback against real Open-Meteo hourly history.

    Evaluates MAE, RMSE, and 80% prediction interval coverage (PICP: share of actuals inside [p10, p90]).
    """
    valid = [
        r for r in (records or [])
        if r.get("timestamp") is not None and r.get("temperature_2m") is not None
    ]
    min_hist = 24
    if len(valid) < min_hist + prediction_length:
        return {
            "status": "insufficient_history",
            "n_origins": 0,
            "n_points": 0,
            "mae_c": None,
            "rmse_c": None,
            "picp_80": None,
        }

    abs_errors: List[float] = []
    sq_errors: List[float] = []
    covered = 0
    origins = 0

    for end_idx in range(min_hist, len(valid) - prediction_length + 1, max(1, stride)):
        hist_slice = valid[max(0, end_idx - 48) : end_idx]
        future_slice = valid[end_idx : end_idx + prediction_length]
        hist_df = history_records_to_dataframe(hist_slice, item_id="backtest")
        preds = _fallback_quantile_forecast(hist_df, prediction_length=prediction_length)
        origins += 1
        for pred, actual_rec in zip(preds, future_slice):
            actual = float(actual_rec["temperature_2m"])
            err = pred["p50"] - actual
            abs_errors.append(abs(err))
            sq_errors.append(err * err)
            if pred["p10"] <= actual <= pred["p90"]:
                covered += 1

    n = len(abs_errors)
    if n == 0:
        return {
            "status": "insufficient_history",
            "n_origins": 0,
            "n_points": 0,
            "mae_c": None,
            "rmse_c": None,
            "picp_80": None,
        }
    return {
        "status": "ok",
        "method": "walk_forward_rolling_origin",
        "n_origins": origins,
        "n_points": n,
        "mae_c": round(sum(abs_errors) / n, 2),
        "rmse_c": round(math.sqrt(sum(sq_errors) / n), 2),
        "picp_80": round(covered / n, 3),
    }
