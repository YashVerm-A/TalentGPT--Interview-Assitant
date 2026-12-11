"""Request/response schemas for the RAG service."""

from __future__ import annotations

from pydantic import BaseModel, Field


class IngestRequest(BaseModel):
    user_id: str = Field(min_length=1, max_length=128)
    text: str = Field(min_length=20, max_length=2_000_000)


class SearchRequest(BaseModel):
    user_id: str = Field(min_length=1, max_length=128)
    query: str = Field(min_length=1, max_length=4000)
    top_k: int = Field(default=4, ge=1, le=10)


class Chunk(BaseModel):
    index: int
    text: str
    score: float


class SearchResponse(BaseModel):
    user_id: str
    query: str
    chunks: list[Chunk]
    backend: str = "python-faiss"


class IngestResponse(BaseModel):
    user_id: str
    chunks: int
    dimensions: int
    backend: str = "python-faiss"


class DeleteResponse(BaseModel):
    user_id: str
    deleted: bool
