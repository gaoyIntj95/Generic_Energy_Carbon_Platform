import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
import service


class ForecastValidation(unittest.TestCase):
    def test_invalid_months_and_quantiles(self):
        for rows in ([], [[1, 2]], [[1, 3, 2]], [[-1, 1, 2]], [[1, 2, float("inf")]]):
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                service.validate_output(rows, 1)

    def test_missing_weights_return_unavailable_without_caching(self):
        request = service.Prediction(data_version="test", series="energy", unit="tce", horizon=1,
                                     months=["2026-01-01", "2026-02-01", "2026-03-01"], target=[1, 2, 3])
        with patch.object(service, "WEIGHTS", Path(__file__) / "missing-weights"):
            with self.assertRaises(HTTPException) as failure:
                service.predict(request)
            self.assertEqual(failure.exception.status_code, 503)
            self.assertFalse(service.cache)
            self.assertIsNone(service.pipeline)


if __name__ == "__main__":
    unittest.main()
