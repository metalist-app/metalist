"""A request that isn't a file is limited in size, in every profile
(docs/ready-to-build/deployment-profiles.md §4): it is read whole into memory. A file streams to
storage at any size and is left alone."""

from http import HTTPStatus

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.api import upload_limits
from app.api.routes import files as files_routes
from app.api.routes import imports as imports_routes
from app.api.transactions import transactional_route
from app.config import API_PREFIX

LIMIT = 200
STREAMED_ENDPOINTS = {files_routes.upload_file_endpoint, imports_routes.upload_import_file}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(upload_limits, "MAX_IN_MEMORY_REQUEST_BYTES", LIMIT)
    app = FastAPI()
    app.add_middleware(upload_limits.UploadLimitMiddleware)
    reached = []

    @app.post("/notes")
    @transactional_route
    def take(body: dict[str, str]) -> dict[str, int]:
        reached.append(body)
        return {"letters": len(body["content"])}

    @app.post(f"{API_PREFIX}/files/upload")
    @transactional_route
    async def stream(body: dict[str, str]) -> dict[str, int]:
        return {"letters": len(body["content"])}

    with TestClient(app) as test_client:
        yield test_client, reached


def test_a_request_over_the_limit_is_refused_politely_before_it_is_read(client):
    test_client, reached = client
    answer = test_client.post("/notes", json={"content": "a" * LIMIT})
    assert answer.status_code == HTTPStatus.BAD_REQUEST
    assert answer.json()["inputRejected"] is True
    assert "too large" in answer.json()["detail"]
    assert reached == []


def test_a_request_within_the_limit_arrives(client):
    test_client, reached = client
    answer = test_client.post("/notes", json={"content": "a"})
    assert answer.status_code == HTTPStatus.OK
    assert reached == [{"content": "a"}]


def test_a_request_that_does_not_say_its_size_is_counted_as_it_arrives(client):
    test_client, reached = client

    def parts():
        yield b'{"content": "'
        yield b"a" * LIMIT
        yield b'"}'

    answer = test_client.post("/notes", content=parts(), headers={"content-type": "application/json"})
    assert answer.status_code == HTTPStatus.REQUEST_ENTITY_TOO_LARGE
    assert reached == []


def test_a_file_streams_in_at_any_size(client):
    test_client, _reached = client
    answer = test_client.post(f"{API_PREFIX}/files/upload", json={"content": "a" * LIMIT})
    assert answer.status_code == HTTPStatus.OK


def test_only_the_routes_that_stream_a_file_are_left_unlimited():
    """The middleware knows the streamed routes by their paths; this holds the two together."""
    from_routes = set()
    for router in (files_routes.router, imports_routes.router):
        for route in router.routes:
            path = f"{API_PREFIX}{route.path}".replace("{upload_id}", "0a1b2c")
            for method in route.methods:
                if upload_limits.is_streamed_file({"method": method, "path": path}):
                    from_routes.add(route.endpoint)
    assert from_routes == STREAMED_ENDPOINTS
    for path in ("/api2/notes", "/api2/files/upload/extra", "/api2/import/uploads", "/api2/import/uploads/a/b/file"):
        assert upload_limits.is_streamed_file({"method": "POST", "path": path}) is False
    assert upload_limits.is_streamed_file({"method": "PUT", "path": f"{API_PREFIX}/files/upload"}) is False


def test_the_limit_is_101_mebibytes():
    assert upload_limits.MAX_IN_MEMORY_REQUEST_BYTES == 101 * 1024 * 1024
