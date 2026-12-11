"""Per-user FAISS + TF-IDF index storage.

Pipeline:
  resume text -> LangChain chunks -> TfidfVectorizer (fit per user)
              -> L2-normalized float32 matrix -> FAISS IndexFlatIP

Because vectors are L2-normalized, FAISS inner product equals cosine
similarity. Each user gets their own vectorizer and index so vocabularies and
document frequencies never leak between users.
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import threading
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

import faiss
import joblib
import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer

from .chunking import split_text

logger = logging.getLogger(__name__)

_SAFE_ID = re.compile(r"[^a-zA-Z0-9_-]")
_MAX_QUERY_CHARS = 4000


@dataclass
class IndexBundle:
    vectorizer: TfidfVectorizer
    index: faiss.Index
    chunks: list[str]
    dimensions: int


def _safe_user_id(user_id: str) -> str:
    cleaned = _SAFE_ID.sub("_", str(user_id))[:120]
    if not cleaned or cleaned in {".", ".."}:
        raise ValueError("Invalid user_id")
    return cleaned


class IndexStore:
    def __init__(self, data_dir: str | Path | None = None) -> None:
        default = Path(__file__).resolve().parents[2] / "data" / "indexes"
        self.data_dir = Path(data_dir or os.getenv("RAG_DATA_DIR") or default)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self._cache: dict[str, IndexBundle] = {}
        self._lock = threading.RLock()

    def _user_dir(self, user_id: str) -> Path:
        return self.data_dir / _safe_user_id(user_id)

    def _files(self, user_id: str) -> tuple[Path, Path, Path]:
        directory = self._user_dir(user_id)
        return directory / "vectorizer.joblib", directory / "index.faiss", directory / "meta.json"

    def ingest(self, user_id: str, text: str) -> dict:
        chunks = split_text(text)
        if not chunks:
            raise ValueError("Text produced no chunks")
        if len(chunks) > 5000:
            raise ValueError("Resume is too large to index")

        vectorizer = TfidfVectorizer(
            lowercase=True,
            ngram_range=(1, 2),
            sublinear_tf=True,
            norm="l2",
            stop_words="english",
            max_features=30_000,
        )
        matrix = vectorizer.fit_transform(chunks).toarray().astype(np.float32)
        faiss.normalize_L2(matrix)
        index = faiss.IndexFlatIP(matrix.shape[1])
        index.add(matrix)

        directory = self._user_dir(user_id)
        directory.mkdir(parents=True, exist_ok=True)
        vectorizer_path, index_path, meta_path = self._files(user_id)
        vectorizer_tmp = vectorizer_path.with_suffix(".joblib.tmp")
        index_tmp = index_path.with_suffix(".faiss.tmp")
        meta_tmp = meta_path.with_suffix(".json.tmp")

        joblib.dump(vectorizer, vectorizer_tmp)
        faiss.write_index(index, str(index_tmp))
        meta = {
            "user_id": user_id,
            "chunks": chunks,
            "dimensions": int(matrix.shape[1]),
            "created_at": datetime.now(UTC).isoformat(),
        }
        meta_tmp.write_text(json.dumps(meta), encoding="utf-8")

        os.replace(vectorizer_tmp, vectorizer_path)
        os.replace(index_tmp, index_path)
        os.replace(meta_tmp, meta_path)

        bundle = IndexBundle(
            vectorizer=vectorizer,
            index=index,
            chunks=chunks,
            dimensions=int(matrix.shape[1]),
        )
        with self._lock:
            self._cache[user_id] = bundle

        logger.info("Indexed resume for user %s: %d chunks, %d dims", user_id, len(chunks), matrix.shape[1])
        return {
            "user_id": user_id,
            "chunks": len(chunks),
            "dimensions": int(matrix.shape[1]),
            "backend": "python-faiss",
        }

    def _load(self, user_id: str) -> IndexBundle | None:
        with self._lock:
            if user_id in self._cache:
                return self._cache[user_id]

        vectorizer_path, index_path, meta_path = self._files(user_id)
        if not (vectorizer_path.exists() and index_path.exists() and meta_path.exists()):
            return None

        vectorizer = joblib.load(vectorizer_path)
        index = faiss.read_index(str(index_path))
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        bundle = IndexBundle(
            vectorizer=vectorizer,
            index=index,
            chunks=meta["chunks"],
            dimensions=int(meta.get("dimensions", index.d)),
        )
        with self._lock:
            self._cache[user_id] = bundle
        return bundle

    def search(self, user_id: str, query: str, top_k: int = 4) -> list[dict]:
        if not query or not query.strip():
            raise ValueError("Query must not be empty")
        bundle = self._load(user_id)
        if bundle is None:
            raise FileNotFoundError("No index for this user")

        query_vector = bundle.vectorizer.transform([query[:_MAX_QUERY_CHARS]]).toarray().astype(np.float32)
        if float(query_vector.sum()) == 0.0:
            return []
        faiss.normalize_L2(query_vector)

        k = min(max(1, top_k), len(bundle.chunks))
        scores, indices = bundle.index.search(query_vector, k)
        results: list[dict] = []
        for score, idx in zip(scores[0], indices[0], strict=False):
            if idx < 0 or score <= 0:
                continue
            results.append(
                {
                    "index": int(idx),
                    "text": bundle.chunks[int(idx)],
                    "score": float(score),
                }
            )
        return results

    def delete(self, user_id: str) -> bool:
        directory = self._user_dir(user_id)
        with self._lock:
            self._cache.pop(user_id, None)
        if not directory.exists():
            return False
        shutil.rmtree(directory)
        logger.info("Deleted index for user %s", user_id)
        return True

    def health(self) -> dict:
        with self._lock:
            cached = len(self._cache)
        return {
            "status": "ok",
            "backend": "python-faiss",
            "faiss_version": getattr(faiss, "__version__", "unknown"),
            "cached_indexes": cached,
        }
