from functools import partial
from email.message import Message
from types import SimpleNamespace
import sqlite3
from app.api.note_requests import SearchSuggestionsRequest, MoveNoteEndpointRequest
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import ssl
from threading import Event, Thread

import pytest
from loguru import logger
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import TypeAdapter, ValidationError

from app import https_proxy
from app.https_proxy import BoundedProxyServer, make_proxy_handler
from app.api.transactions import transactional_route
from app.api.note_requests import ViewDiffRequest, ResizeNoteImageRequest
from app.security.request_boundary import RequestBoundaryMiddleware
from app.services import file_storage
from main import _build_https_proxy_forward_headers
from app.security.trusted_proxies import NO_TRUSTED_PROXIES


def test_https_delivers_first_chunk_before_backend_finishes(tmp_path):
    release = Event()
    class Backend(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header('Transfer-Encoding', 'chunked')
            self.end_headers()
            self.wfile.write(b'6\r\nfirst\n\r\n')
            self.wfile.flush()
            assert release.wait(3)
            self.wfile.write(b'5\r\nlast\n\r\n0\r\n\r\n')
        def log_message(self, *args):
            return
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'localhost')])
    now = datetime.now(timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(minutes=1))
            .not_valid_after(now + timedelta(days=1)).sign(key, hashes.SHA256()))
    cert_path, key_path = tmp_path/'cert.pem', tmp_path/'key.pem'
    cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    backend = ThreadingHTTPServer(('127.0.0.1', 0), Backend)
    proxy = BoundedProxyServer(('127.0.0.1', 0), make_proxy_handler(backend_host='127.0.0.1', backend_port=backend.server_port, forward_headers=partial(_build_https_proxy_forward_headers, trusted_proxies=NO_TRUSTED_PROXIES)))
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert_path, key_path)
    proxy.socket = context.wrap_socket(proxy.socket, server_side=True, do_handshake_on_connect=False)
    threads = [Thread(target=server.serve_forever, daemon=True) for server in (backend, proxy)]
    for thread in threads:
        thread.start()
    client_context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    client_context.check_hostname = False
    client_context.verify_mode = ssl.CERT_NONE
    client = http.client.HTTPSConnection('127.0.0.1', proxy.server_port, context=client_context, timeout=2)
    try:
        client.request('GET', '/')
        response = client.getresponse()
        assert response.read(6) == b'first\n'
        assert not release.is_set()
        release.set()
        assert response.read() == b'last\n'
    finally:
        release.set()
        client.close()
        for server in (proxy, backend):
            server.shutdown()
            server.server_close()
        for thread in threads:
            thread.join(3)





@pytest.mark.parametrize('header,value', [('Host','[broken'),('Origin','http://[broken')])
def test_malformed_authority_returns_4xx_through_middleware(header, value):
    app = FastAPI()
    app.add_middleware(RequestBoundaryMiddleware, allowed_hosts=frozenset({'localhost'}), accepts_own_addresses=False)
    @app.post('/fixture')
    @transactional_route
    def endpoint():
        raise AssertionError('Malformed request reached route')
    with TestClient(app, base_url='http://localhost') as client:
        response = client.post('/fixture', headers={'Host':'localhost','Origin':'http://localhost',header:value})
    assert response.status_code in (400, 403)


def test_required_request_schema_rejects_bad_input_before_route():
    app = FastAPI()
    @app.post('/view')
    @transactional_route
    def endpoint(payload: ViewDiffRequest):
        raise AssertionError('Invalid body reached route')
    client = TestClient(app)
    assert client.post('/view', json={}).status_code == 422
    assert client.post('/view', json={'clientId': 'PRIVATE_CANARY'}).status_code == 422
    schema = app.openapi()['components']['schemas']['ViewDiffRequest']
    assert set(schema['required']) == {'clientId','editingNoteId','findRevealNoteId','search','tabId','undoContext','tabViewEmpty','visibleTopRootId','visibleBottomRootId','isUntaggedView','startAtListEnd','editingInWindow'}


@pytest.fixture
def transport_proxy():
    class Backend(BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers['Content-Length']))
            assert self.headers.get('X-Remove') is None
            assert self.headers['X-Forwarded-For'] == '127.0.0.1'
            self.send_response(200)
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Connection', 'X-Private')
            self.send_header('X-Private', 'upstream-only')
            self.end_headers()
            self.wfile.write(body)
        def do_HEAD(self):
            self.send_response(200)
            self.send_header('Content-Length', '123')
            self.end_headers()
        def log_message(self, *args):
            return
    backend = ThreadingHTTPServer(('127.0.0.1', 0), Backend)
    proxy = BoundedProxyServer(('127.0.0.1', 0), make_proxy_handler(backend_host='127.0.0.1', backend_port=backend.server_port, forward_headers=partial(_build_https_proxy_forward_headers, trusted_proxies=NO_TRUSTED_PROXIES)))
    threads = [Thread(target=server.serve_forever, kwargs={'poll_interval': .01}, daemon=True) for server in (backend, proxy)]
    for thread in threads:
        thread.start()
    try:
        yield proxy
    finally:
        for server in (proxy, backend):
            server.shutdown()
            server.server_close()
        for thread in threads:
            thread.join(2)


@pytest.mark.parametrize('headers,status', [
    ([('Content-Length', '0'), ('Content-Length', '0')], 400),
    ([('Transfer-Encoding', 'chunked')], 501),
    ([('Content-Length', '0'), ('Transfer-Encoding', 'chunked')], 400),
    ([('Host', 'second-host')], 400),
    ([('Content-Length', '-1')], 400),
    ([('Connection', 'Content-Length')], 400),
])
def test_proxy_rejects_ambiguous_framing(transport_proxy, headers, status):
    client = http.client.HTTPConnection('127.0.0.1', transport_proxy.server_port, timeout=2)
    try:
        client.putrequest('POST', '/')
        for key, value in headers:
            client.putheader(key, value)
        client.endheaders()
        assert client.getresponse().status == status
    finally:
        client.close()


def test_proxy_streams_binary_body_strips_hop_headers_and_preserves_head(transport_proxy):
    body = bytes(range(256)) * 1024
    client = http.client.HTTPConnection('127.0.0.1', transport_proxy.server_port, timeout=2)
    try:
        client.request('POST', '/', body=body, headers={'Connection': 'X-Remove', 'X-Remove': 'secret', 'X-Forwarded-For': 'spoofed'})
        response = client.getresponse()
        assert response.status == 200
        assert response.getheader('X-Private') is None
        assert response.read() == body
        client.request('HEAD', '/')
        response = client.getresponse()
        assert response.status == 200
        assert response.getheader('Content-Length') == '123'
        assert response.getheader('Transfer-Encoding') is None
        assert response.read() == b''
    finally:
        client.close()


_SILENCE_LIMIT_SECONDS = 0.2
_LONGER_THAN_THE_SILENCE_LIMIT_SECONDS = 0.8


@pytest.fixture
def slow_metalist():
    """A proxy before a MetaList that says nothing until its work is done (an import)."""
    finished = []

    class Backend(BaseHTTPRequestHandler):
        def do_POST(self):
            Event().wait(_LONGER_THAN_THE_SILENCE_LIMIT_SECONDS)
            finished.append(self.path)
            self.send_response(200)
            self.send_header('Content-Length', '8')
            self.end_headers()
            self.wfile.write(b'imported')

        def log_message(self, *args):
            return

    backend = ThreadingHTTPServer(('127.0.0.1', 0), Backend)
    proxy = BoundedProxyServer(('127.0.0.1', 0), make_proxy_handler(backend_host='127.0.0.1', backend_port=backend.server_port, forward_headers=partial(_build_https_proxy_forward_headers, trusted_proxies=NO_TRUSTED_PROXIES)))
    threads = [Thread(target=server.serve_forever, kwargs={'poll_interval': .01}, daemon=True) for server in (backend, proxy)]
    for thread in threads:
        thread.start()
    try:
        yield proxy, finished
    finally:
        for server in (proxy, backend):
            server.shutdown()
            server.server_close()
        for thread in threads:
            thread.join(2)


def _post_an_import(proxy):
    client = http.client.HTTPConnection('127.0.0.1', proxy.server_port, timeout=10)
    try:
        client.request('POST', '/api2/import/folder', headers={'Content-Length': '0'})
        response = client.getresponse()
        return response.status, response.read()
    finally:
        client.close()


def test_an_import_that_works_longer_than_a_silent_minute_is_waited_for(slow_metalist, monkeypatch):
    """The proxy gave up after a silent minute: the page said the import had failed while it went
    on, and importing again brought everything in twice (2026-12-26)."""
    monkeypatch.setattr(https_proxy, 'IDLE_TIMEOUT_SECONDS', _SILENCE_LIMIT_SECONDS)
    proxy, finished = slow_metalist
    assert _post_an_import(proxy) == (200, b'imported')
    assert finished == ['/api2/import/folder']


def test_an_answer_is_waited_for_no_longer_than_a_request_may_take(slow_metalist, monkeypatch):
    monkeypatch.setattr(https_proxy, 'MAX_ANSWER_WAIT_SECONDS', _SILENCE_LIMIT_SECONDS)
    proxy, finished = slow_metalist
    status, _body = _post_an_import(proxy)
    assert status == 502
    assert finished == []


_PIECE = b'0123456789abcdef'
_PIECES = 8
_PIECE_EVERY_SECONDS = 0.1


@pytest.fixture
def metalist_with_long_transfers():
    """A proxy before a MetaList that sends a download in pieces and reads an upload to its end."""
    asked = []
    stalls = Event()

    class Backend(BaseHTTPRequestHandler):
        def do_GET(self):
            asked.append(self.path)
            if self.path == '/silent':
                stalls.wait(10)
                return
            self.send_response(200)
            self.send_header('Content-Length', str(len(_PIECE) * _PIECES))
            self.end_headers()
            for number in range(_PIECES):
                if self.path == '/stalls' and number == 1:
                    stalls.wait(10)
                    return
                self.wfile.write(_PIECE)
                Event().wait(_PIECE_EVERY_SECONDS)

        def do_POST(self):
            asked.append(self.path)
            body = self.rfile.read(int(self.headers['Content-Length']))
            self.send_response(200)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            return

    backend = ThreadingHTTPServer(('127.0.0.1', 0), Backend)
    proxy = BoundedProxyServer(('127.0.0.1', 0), make_proxy_handler(backend_host='127.0.0.1', backend_port=backend.server_port, forward_headers=partial(_build_https_proxy_forward_headers, trusted_proxies=NO_TRUSTED_PROXIES)))
    threads = [Thread(target=server.serve_forever, kwargs={'poll_interval': .01}, daemon=True) for server in (backend, proxy)]
    for thread in threads:
        thread.start()
    client = http.client.HTTPConnection('127.0.0.1', proxy.server_port, timeout=10)
    try:
        yield client, asked
    finally:
        stalls.set()
        client.close()
        for server in (proxy, backend):
            server.shutdown()
            server.server_close()
        for thread in threads:
            thread.join(2)


def test_a_download_still_moving_is_never_cut_off(metalist_with_long_transfers, monkeypatch):
    """Download Your Own Copy… stopped after 30 minutes however steadily it went, about 2 GB at
    10 Mbit/s, and left an archive that can't be restored (2026-12-27)."""
    monkeypatch.setattr(https_proxy, 'MAX_ANSWER_WAIT_SECONDS', _SILENCE_LIMIT_SECONDS)
    client, _asked = metalist_with_long_transfers
    client.request('GET', '/moves')
    assert client.getresponse().read() == _PIECE * _PIECES


def test_an_upload_still_moving_is_never_cut_off(metalist_with_long_transfers, monkeypatch):
    monkeypatch.setattr(https_proxy, 'MAX_ANSWER_WAIT_SECONDS', _SILENCE_LIMIT_SECONDS)
    # Each piece fills the proxy's read, so it looks at its clock between them.
    monkeypatch.setattr(https_proxy, 'CHUNK_BYTES', len(_PIECE))
    client, _asked = metalist_with_long_transfers
    client.putrequest('POST', '/upload')
    client.putheader('Content-Length', str(len(_PIECE) * _PIECES))
    client.endheaders()
    for _number in range(_PIECES):
        client.send(_PIECE)
        Event().wait(_PIECE_EVERY_SECONDS)
    response = client.getresponse()
    assert (response.status, response.read()) == (200, _PIECE * _PIECES)


def test_a_download_that_stands_still_ends_as_incomplete(metalist_with_long_transfers, monkeypatch):
    monkeypatch.setattr(https_proxy, 'IDLE_TIMEOUT_SECONDS', _SILENCE_LIMIT_SECONDS)
    client, _asked = metalist_with_long_transfers
    client.request('GET', '/stalls')
    with pytest.raises(http.client.IncompleteRead):
        client.getresponse().read()


def test_an_upload_that_stands_still_is_given_up_on(metalist_with_long_transfers, monkeypatch):
    monkeypatch.setattr(https_proxy, 'IDLE_TIMEOUT_SECONDS', _SILENCE_LIMIT_SECONDS)
    client, _asked = metalist_with_long_transfers
    client.putrequest('POST', '/upload')
    client.putheader('Content-Length', str(len(_PIECE) * _PIECES))
    client.endheaders()
    client.send(_PIECE)
    assert client.getresponse().status == 502


def test_a_read_never_answered_waits_its_time_once(metalist_with_long_transfers, monkeypatch):
    """A read is tried twice, and the two tries share the time one answer may take."""
    monkeypatch.setattr(https_proxy, 'MAX_ANSWER_WAIT_SECONDS', _SILENCE_LIMIT_SECONDS)
    client, asked = metalist_with_long_transfers
    client.request('GET', '/silent')
    assert client.getresponse().status == 502
    assert asked == ['/silent']


def test_proxy_retries_one_bodyless_get_after_upstream_reset(monkeypatch):
    connections = []
    statuses = []

    class Connection:
        def __init__(self):
            self.is_closed = False
            self.sock = SimpleNamespace(settimeout=lambda seconds: None)
            connections.append(self)

        def putrequest(self, *args, **kwargs):
            return None

        def putheader(self, *args):
            return None

        def endheaders(self):
            return None

        def getresponse(self):
            if len(connections) == 1:
                raise ConnectionResetError("transient upstream reset")
            headers = Message()
            headers["Content-Length"] = "0"
            return SimpleNamespace(
                status=204, reason="No Content", headers=headers,
                getheaders=lambda: list(headers.items()),
                getheader=headers.get, length=0,
            )

        def close(self):
            self.is_closed = True

    monkeypatch.setattr(
        http.client, "HTTPConnection", lambda *args, **kwargs: Connection(),
    )
    handler_type = make_proxy_handler(
        backend_host="127.0.0.1", backend_port=1,
        forward_headers=partial(_build_https_proxy_forward_headers, trusted_proxies=NO_TRUSTED_PROXIES),
    )
    handler = object.__new__(handler_type)
    handler.headers = Message()
    handler.headers["Host"] = "localhost"
    handler.command, handler.path = "GET", "/api2/notes/tab-state"
    handler.client_address = ("127.0.0.1", 1)
    handler.close_connection = False
    handler.send_response = lambda status, reason: statuses.append(status)
    handler.send_header = lambda *args: None
    handler.end_headers = lambda: None
    handler.send_error = lambda status, reason: statuses.append(status)
    handler.wfile = BytesIO()

    handler._proxy()

    assert statuses == [204]
    assert len(connections) == 2
    assert all(connection.is_closed for connection in connections)


def test_a_read_that_timed_out_is_not_asked_again_when_the_timer_ends_early(monkeypatch):
    """A socket's timer can end a moment before the clock reaches the deadline, as it did on Windows
    (GitHub, 2026-12-31). Time looked left over, so the read MetaList had never answered went out again."""
    connections = []
    waits = []
    answers = []

    class Connection:
        def __init__(self):
            self.is_closed = False
            self.sock = SimpleNamespace(settimeout=waits.append)
            connections.append(self)

        def putrequest(self, *args, **kwargs):
            return None

        def putheader(self, *args):
            return None

        def endheaders(self):
            return None

        def getresponse(self):
            raise TimeoutError("timed out")

        def close(self):
            self.is_closed = True

    monkeypatch.setattr(http.client, "HTTPConnection", lambda *args, **kwargs: Connection())
    # The clock stands still, so the whole wait still seems to be left when the timer ends it.
    monkeypatch.setattr(https_proxy, "time", SimpleNamespace(monotonic=lambda: 0.0))
    handler_type = make_proxy_handler(
        backend_host="127.0.0.1", backend_port=1,
        forward_headers=partial(_build_https_proxy_forward_headers, trusted_proxies=NO_TRUSTED_PROXIES),
    )
    handler = object.__new__(handler_type)
    handler.headers = Message()
    handler.headers["Host"] = "localhost"
    handler.command, handler.path = "GET", "/api2/notes/tab-state"
    handler.client_address = ("127.0.0.1", 1)
    handler.close_connection = False
    handler.send_error = lambda status, reason: answers.append((status, reason))

    handler._proxy()

    assert waits == [https_proxy.MAX_ANSWER_WAIT_SECONDS]
    assert answers == [(502, "Upstream transport failed")]
    assert len(connections) == 1
    assert connections[0].is_closed


def test_proxy_does_not_replay_post_and_logs_sanitized_failure(monkeypatch):
    connections = []
    statuses = []

    class Connection:
        def __init__(self):
            self.is_closed = False
            self.sock = SimpleNamespace(settimeout=lambda seconds: None)
            connections.append(self)

        def putrequest(self, *args, **kwargs):
            return None

        def putheader(self, *args):
            return None

        def endheaders(self):
            return None

        def getresponse(self):
            raise ConnectionResetError("private transport details")

        def close(self):
            self.is_closed = True

    monkeypatch.setattr(
        http.client, "HTTPConnection", lambda *args, **kwargs: Connection(),
    )
    handler_type = make_proxy_handler(
        backend_host="127.0.0.1", backend_port=1,
        forward_headers=partial(_build_https_proxy_forward_headers, trusted_proxies=NO_TRUSTED_PROXIES),
    )
    handler = object.__new__(handler_type)
    handler.headers = Message()
    handler.headers["Host"] = "localhost"
    handler.headers["Content-Length"] = "0"
    handler.command, handler.path = "POST", "/api2/notes/tab-state"
    handler.client_address = ("127.0.0.1", 1)
    handler.close_connection = False
    handler.send_error = lambda status, reason: statuses.append((status, reason))

    records = []
    sink_id = logger.add(lambda message: records.append(str(message)), level="ERROR")
    try:
        handler._proxy()
    finally:
        logger.remove(sink_id)

    assert statuses == [(502, "Upstream transport failed")]
    assert len(connections) == 1
    assert connections[0].is_closed
    assert any("proxy.transport_failed stage=upstream method=POST error_type=ConnectionResetError" in record for record in records)
    assert "private transport details" not in "".join(records)


def test_real_application_rejects_invalid_input_without_disclosing_body(tmp_path):
    script = '''
from fastapi.testclient import TestClient
from app.main import app
from app.services.tokens import token_service
from app.config import API_PREFIX
client = TestClient(app, base_url="http://localhost")
token = token_service.create_token(client_info="fixture", dek=None)
headers = {"Authorization": "Bearer " + token, "X-Metalist-Tab-Id":"tab", "Origin":"http://localhost"}
for path, payload in [("/notes/view", {"clientId":"PRIVATE_CANARY"}), ("/auth/client-state/preferences", {"preferences":{"unknown":"PRIVATE_CANARY"}})]:
    method = "PUT" if "preferences" in path else "POST"
    response = client.request(method, API_PREFIX + path, json=payload, headers=headers)
    assert response.status_code == 422, (response.status_code, response.text)
    assert "PRIVATE_CANARY" not in response.text
for header, value in [("Host", "[broken"), ("Origin", "http://[broken")]:
    response = client.post(API_PREFIX + "/notes/view", headers=dict(headers, **{header:value}), json={})
    assert response.status_code in (400,403), response.text
assert client.post("/api/obsolete", headers=headers).status_code == 410
assert not any("/sounds" in path for path in app.openapi()["paths"])
assert client.post(API_PREFIX + "/ontology/rules", headers=headers, json={}).status_code == 422
rules = API_PREFIX + "/ontology/rules"
invalid_rule = client.post(rules, headers=headers, json={"text": "a OR => b"})
assert invalid_rule.status_code == 400, invalid_rule.text
assert "OR needs a term after it" in invalid_rule.json()["detail"], invalid_rule.text
valid = {"text": "a OR b => c"}
saved = client.post(rules, headers=headers, json=valid)
assert saved.status_code == 200, saved.text
rule_id = saved.json()["id"]
invalid_edit = client.put(f"{rules}/{rule_id}", headers=headers, json={"text": "(a OR b) => c"})
assert invalid_edit.status_code == 400, invalid_edit.text
assert "Invalid tag token" in invalid_edit.json()["detail"], invalid_edit.text
assert client.get(rules, headers=headers).json()["rules"] == [{"id": rule_id, **valid}]
assert client.post(API_PREFIX + "/notes/tab-state/new-tab", headers=headers, json={"copyFromTabId":"stale","copiesView":True,"isPage":False,"clientId":"client"}).status_code == 400
assert client.post(API_PREFIX + "/reminders/evaluate", headers=headers, json={"now":"bad-date","local_date":"bad-date","activity_kind":"visible"}).status_code == 400
state = client.get(API_PREFIX + "/notes/tab-state", headers=headers).json()
view = {"clientId":"client", "editingNoteId":None, "findRevealNoteId":None, "search":None, "tabId":state["activeTabId"], "undoContext":"client", "tabViewEmpty":True, "visibleTopRootId":None, "visibleBottomRootId":None,"isUntaggedView":False,"startAtListEnd":False,"editingInWindow":False}
response = client.post(API_PREFIX + "/notes/view", headers=headers, json=view)
assert response.status_code == 200, (response.status_code, response.text)
'''
    environment = dict(os.environ, METALIST_DATA_DIRECTORY=str(tmp_path), METALIST_ENVIRONMENT='production')
    result = subprocess.run([sys.executable, '-c', script], env=environment, capture_output=True, encoding="utf-8", timeout=30)
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.parametrize('body', [
    {'query':'', 'windowDays':[1,1]},
    {'query':'', 'windowDays':[366]},
    {'query':'', 'windowDays':[True]},
])
def test_search_window_contract_rejects_invalid_values(body):
    with pytest.raises(ValidationError):
        TypeAdapter(SearchSuggestionsRequest).validate_python(body)


def test_browser_move_and_viewport_contract_remain_accepted():
    payload = {'tab_id':'tab','new_parent_id':None,'sibling_id':'sibling','position':'BEFORE',
               'clientId':'client','undoContext':'tab','viewport':{'scrollY':0,'scrollAnchor':None}}
    assert TypeAdapter(MoveNoteEndpointRequest).validate_python(payload) == payload
    payload['position'] = 'sideways'
    with pytest.raises(ValidationError):
        TypeAdapter(MoveNoteEndpointRequest).validate_python(payload)


@pytest.mark.parametrize('disconnect_at', ['client', 'backend', 'truncated'])
def test_proxy_closes_upstream_when_transfer_disconnects(monkeypatch, disconnect_at):
    closed = Event()
    def read_chunk(size):
        assert size == 64 * 1024
        if disconnect_at == 'backend':
            raise ConnectionResetError()
        if disconnect_at == 'truncated':
            return b''
        return b'chunk'
    response = SimpleNamespace(length=10, status=200, reason='OK', headers=Message(), getheaders=lambda:[], getheader=lambda name:None, read1=read_chunk)
    connection = SimpleNamespace(sock=SimpleNamespace(settimeout=lambda seconds: None), putrequest=lambda *a,**k:None, putheader=lambda *a:None, endheaders=lambda:None, getresponse=lambda:response, close=closed.set)
    monkeypatch.setattr(http.client, 'HTTPConnection', lambda *a,**k:connection)
    handler_type = make_proxy_handler(backend_host='127.0.0.1', backend_port=1, forward_headers=partial(_build_https_proxy_forward_headers, trusted_proxies=NO_TRUSTED_PROXIES))
    handler = object.__new__(handler_type)
    handler.headers = Message()
    handler.headers['Host'] = 'localhost'
    handler.command, handler.path, handler.client_address = 'GET', '/', ('127.0.0.1', 1)
    handler.close_connection = False
    handler.send_response = lambda *a:None
    handler.send_header = lambda *a:None
    handler.end_headers = lambda:None
    class DisconnectedWriter:
        def flush(self):
            return
        def write(self, value):
            raise BrokenPipeError()
    handler.wfile = DisconnectedWriter()
    handler._proxy()
    assert closed.is_set()
    assert handler.close_connection
