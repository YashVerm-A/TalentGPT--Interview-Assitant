"""Resume chunking with LangChain's token-aware text splitter.

Target: ~256 tokens per chunk with 40 tokens of overlap. `cl100k_base` is a
reasonable approximation for Claude tokenization; exact Claude token counts
are not exposed by a public offline tokenizer, so this is intentionally
approximate (and documented in the README).

If tiktoken cannot download its encoding (offline first run), we fall back to
a character-based recursive splitter at ~4 characters per token, preserving
the same semantic chunking strategy.
"""

from __future__ import annotations

import logging
import re
from functools import lru_cache

from langchain_text_splitters import RecursiveCharacterTextSplitter

logger = logging.getLogger(__name__)

CHUNK_SIZE_TOKENS = 256
CHUNK_OVERLAP_TOKENS = 40
SEPARATORS = ["\n\n", "\n", ". ", "? ", "! ", "; ", ", ", " ", ""]


@lru_cache(maxsize=1)
def _token_splitter() -> RecursiveCharacterTextSplitter | None:
    try:
        return RecursiveCharacterTextSplitter.from_tiktoken_encoder(
            encoding_name="cl100k_base",
            chunk_size=CHUNK_SIZE_TOKENS,
            chunk_overlap=CHUNK_OVERLAP_TOKENS,
            separators=SEPARATORS,
        )
    except Exception as exc:  # pragma: no cover - depends on network/cache
        logger.warning("tiktoken splitter unavailable (%s); using character fallback", exc)
        return None


@lru_cache(maxsize=1)
def _character_splitter() -> RecursiveCharacterTextSplitter:
    # ~4 chars/token => 256 tokens ~= 1024 chars; 40 tokens ~= 160 chars.
    return RecursiveCharacterTextSplitter(
        chunk_size=CHUNK_SIZE_TOKENS * 4,
        chunk_overlap=CHUNK_OVERLAP_TOKENS * 4,
        separators=SEPARATORS,
    )


def split_text(text: str) -> list[str]:
    """Split resume text into overlapping chunks, dropping empty pieces."""
    if not text or not text.strip():
        return []

    cleaned = re.sub(r"[ \t]+", " ", text).strip()
    splitter = _token_splitter()
    chunks = splitter.split_text(cleaned) if splitter else _character_splitter().split_text(cleaned)
    return [chunk.strip() for chunk in chunks if chunk.strip()]
