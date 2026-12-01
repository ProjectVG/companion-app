import sys
import tempfile
import unittest
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from companion_engine.model import EvaluationBudget
from companion_engine.runtime import ResponderError


class BudgetTest(unittest.TestCase):
    def test_restart_cannot_reset_budget(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "budget.sqlite3"
            for _ in range(40):
                EvaluationBudget(path).reserve()
            with self.assertRaises(ResponderError):
                EvaluationBudget(path).reserve()

    def test_concurrent_reservations_stop_at_limit(self):
        with tempfile.TemporaryDirectory() as directory:
            budget = EvaluationBudget(Path(directory) / "budget.sqlite3")
            def reserve(_):
                try:
                    budget.reserve()
                    return True
                except ResponderError:
                    return False
            with ThreadPoolExecutor(max_workers=8) as pool:
                self.assertEqual(sum(pool.map(reserve, range(50))), 40)
