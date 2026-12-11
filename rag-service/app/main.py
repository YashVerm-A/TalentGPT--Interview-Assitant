"""TalentGPT v2 RAG service.

FastAPI wrapper around the per-user TF-IDF + FAISS index. The Node backend is
the only intended client; the service is stateless apart from on-disk indexes.
"""

from __future__ import annotations

import logging

from fastapi import FastAPI, HTTPException, Request

from .index_store import IndexStore
from .schemas import (
    DeleteResponse,
    IngestRequest,
    IngestResponse,
    SearchRequest,
    SearchResponse,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
logger = logging.getLogger("talentgpt.rag")

app = FastAPI(
    title="TalentGPT v2 RAG Service",
    version="2.0.0",
    description="Per-user TF-IDF embeddings with FAISS cosine-similarity retrieval.",
)


def get_store(request: Request) -> IndexStore:
    if not hasattr(request.app.state, "store"):
        request.app.state.store = IndexStore()
    return request.app.state.store


@app.get("/health")
def health(request: Request) -> dict:
    return get_store(request).health()


@app.post("/ingest", response_model=IngestResponse)
def ingest(payload: IngestRequest, request: Request) -> IngestResponse:
    try:
        result = get_store(request).ingest(payload.user_id, payload.text)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return IngestResponse(**result)


@app.post("/search", response_model=SearchResponse)
def search(payload: SearchRequest, request: Request) -> SearchResponse:
    try:
        chunks = get_store(request).search(payload.user_id, payload.query, payload.top_k)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail="No index found for this user") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return SearchResponse(
        user_id=payload.user_id,
        query=payload.query,
        chunks=chunks,
        backend="python-faiss",
    )


@app.delete("/index/{user_id}", response_model=DeleteResponse)
def delete_index(user_id: str, request: Request) -> DeleteResponse:
    try:
        deleted = get_store(request).delete(user_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return DeleteResponse(user_id=user_id, deleted=deleted)
