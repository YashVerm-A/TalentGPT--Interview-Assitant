#
# TalentGPT v2 RAG service (FastAPI + FAISS).
# Build from the repository root:
#   docker build -f rag-service/Dockerfile -t talentgpt-rag .

# ---------------------------------------------------------------------------
# Python dependencies (wheels only; nothing to compile at runtime)
# ---------------------------------------------------------------------------
FROM python:3.12-slim AS deps

ENV PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /srv

COPY rag-service/requirements.txt ./requirements.txt

RUN pip install --prefix=/install -r requirements.txt

# ---------------------------------------------------------------------------
# Runtime
# ---------------------------------------------------------------------------
FROM python:3.12-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    RAG_DATA_DIR=/data/rag

# FAISS needs the GNU OpenMP runtime, which slim images omit.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /srv

COPY --from=deps /install /usr/local
COPY rag-service/app ./app

RUN useradd --create-home --uid 10001 app \
    && mkdir -p /data/rag \
    && chown -R app:app /srv /data/rag

USER app

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=5 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3)"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
