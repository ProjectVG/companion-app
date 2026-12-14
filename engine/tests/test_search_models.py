import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "vendor" / "memlab"))

from companion_engine.search_models import build_search_models, missing_models  # noqa: E402

MODELS = os.environ.get("COMPANION_SEARCH_MODELS")


class SearchModelSelectionTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_missing_models_names_every_absent_file(self):
        self.assertEqual(len(missing_models("onnx-int8", self.root)), 4)

    def test_backends_keep_separate_vector_caches(self):
        torch_embedder, _, _ = build_search_models("torch", self.root, self.root)
        onnx_embedder, _, _ = build_search_models("onnx-int8", self.root, self.root)
        self.assertNotEqual(torch_embedder.path, onnx_embedder.path)

    def test_onnx_without_files_reports_unavailable(self):
        from memlab.embed import EmbedUnavailable
        from memlab.rerank import RerankUnavailable

        embedder, reranker, _ = build_search_models("onnx-int8", self.root, self.root)
        with self.assertRaises(EmbedUnavailable):
            embedder.encode(["합성 문장"])
        with self.assertRaises(RerankUnavailable):
            reranker.score("합성 질문", ["합성 문장"])


@unittest.skipUnless(MODELS, "COMPANION_SEARCH_MODELS에 변환한 모델이 있을 때만")
class OnnxModelTest(unittest.TestCase):
    def test_related_memory_scores_higher(self):
        with tempfile.TemporaryDirectory() as temp:
            embedder, reranker, warmup = build_search_models("onnx-int8", Path(temp), Path(MODELS))
            warmup()
            vectors = embedder.encode(["고양이를 두 마리 키운다.", "금요일에 면접이 있다."])
            related, unrelated = reranker.score("면접이 언제였지?", ["금요일에 면접이 있다.", "고양이를 두 마리 키운다."])
        self.assertEqual(vectors.shape, (2, 1024))
        self.assertGreater(related, unrelated)


if __name__ == "__main__":
    unittest.main()
