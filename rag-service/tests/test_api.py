import pytest
from fastapi.testclient import TestClient

from app.index_store import IndexStore
from app.main import app

RESUME = """
Priya Sharma
priya.sharma@example.com | +91 98765 43210

EXPERIENCE
Software Engineer, Acme Cloud (2022-2025)
Built Python microservices handling 2 million requests per day.
Reduced p95 API latency by 38 percent using Redis caching and query tuning.
Led a team of four engineers to launch a REST API used by 120 enterprise customers.

EDUCATION
B.Tech in Computer Science, 2022

SKILLS
Python, JavaScript, SQL, Docker, Kubernetes, AWS, system design, machine learning

PROJECTS
Interview Coach — a RAG application using FAISS, TF-IDF and the Claude API.
"""


@pytest.fixture()
def client(tmp_path):
    app.state.store = IndexStore(tmp_path)
    with TestClient(app) as test_client:
        yield test_client


def test_health(client):
    response = client.get("/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["backend"] == "python-faiss"


def test_ingest_search_and_delete(client):
    ingest = client.post("/ingest", json={"user_id": "user-1", "text": RESUME})
    assert ingest.status_code == 200
    assert ingest.json()["chunks"] >= 1

    search = client.post(
        "/search",
        json={"user_id": "user-1", "query": "Python backend API latency", "top_k": 3},
    )
    assert search.status_code == 200
    body = search.json()
    assert body["chunks"]
    assert body["chunks"][0]["score"] > 0
    assert "Python" in body["chunks"][0]["text"]

    deleted = client.delete("/index/user-1")
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True

    missing = client.post("/search", json={"user_id": "user-1", "query": "Python"})
    assert missing.status_code == 404


def test_search_without_index_returns_404(client):
    response = client.post("/search", json={"user_id": "nobody", "query": "Python"})
    assert response.status_code == 404


def test_invalid_top_k_is_rejected(client):
    response = client.post(
        "/search",
        json={"user_id": "user-1", "query": "Python", "top_k": 99},
    )
    assert response.status_code == 422


def test_ingest_empty_text_is_rejected(client):
    response = client.post("/ingest", json={"user_id": "user-1", "text": "   "})
    assert response.status_code == 422
