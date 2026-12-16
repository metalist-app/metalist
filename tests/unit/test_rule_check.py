"""A tag rule checked as it is typed (2026-12-13).

The maintainer typed `@created >= 2017 @created <= 2018` as a condition in Edit Tag
Relationships, pressed Add rule, and got the red "Something went wrong": the server refused
the rule, and the editor threw the refusal as an unexpected error. Asked for: "disallow while
I'm typing and give me feedback". The editor asks `POST /ontology/rules/check` what is wrong
with the rule as it is typed, and saves only one that answer accepts.
"""

import os
import subprocess
import sys

import pytest

from app.services.input_errors import InputRejected
from app.services.tag_ontology import OntologyParseError, parse_rules_text


def _refusal(text: str) -> OntologyParseError:
    with pytest.raises(OntologyParseError) as refused:
        parse_rules_text(text=text, filename="ontology_rules:check")
    return refused.value


def test_a_rule_that_does_not_parse_is_rejected_input() -> None:
    """Rejected input is answered politely and reloads nothing (`transactional_route`); as a
    plain exception the refusal of a mistyped rule reloaded the whole vault."""
    assert isinstance(_refusal("(@created >= 2017) => old"), InputRejected)


@pytest.mark.parametrize(
    "text",
    [
        "(jogging:miles > 10) => long-run",
        "(jogging:miles >10) => long-run",
        "(apartment >= 2017) => old",
        "(@created>=2017 <2018) => old",
    ],
)
def test_a_comparison_split_by_a_space_says_to_write_it_without_spaces(text: str) -> None:
    assert _refusal(text).message == "Write a comparison without spaces (for example jogging:miles>2)"


def test_the_date_term_split_by_spaces_says_how_to_write_it() -> None:
    assert (
        _refusal("(@created >= 2017 @created <= 2018) => test123").message
        == "Compare @created with a date (for example @created>=2026-01)"
    )


_CHECK_SCRIPT = '''
from fastapi.testclient import TestClient
from app.main import app
from app.services.tokens import token_service
from app.config import API_PREFIX
client = TestClient(app, base_url="http://localhost")
token = token_service.create_token(client_info="fixture", dek=None)
headers = {"Authorization": "Bearer " + token, "X-Metalist-Tab-Id":"tab", "Origin":"http://localhost"}
rules = API_PREFIX + "/ontology/rules"

def problem_of(text):
    answer = client.post(rules + "/check", headers=headers, json={"text": text})
    assert answer.status_code == 200, (answer.status_code, answer.text)
    assert set(answer.json()) == {"problem"}, answer.text
    return answer.json()["problem"]

# As typed by the maintainer, then as it should be written.
assert problem_of("(@created >= 2017 @created <= 2018) => test123") == "Compare @created with a date (for example @created>=2026-01)"
assert problem_of("(@created>=2017 @created<=2018) => test123") == ""
assert problem_of("(jogging:miles > 10) => long-run") == "Write a comparison without spaces (for example jogging:miles>2)"
assert problem_of("apartment OR => home") == "OR needs a term after it"
assert problem_of('"unclosed => home') == "Unclosed quote '\\"'"
assert problem_of("apartment => home") == ""
# Checking saves nothing.
assert client.get(rules, headers=headers).json()["rules"] == []
assert client.post(rules + "/check", headers=headers, json={}).status_code == 422
assert client.post(rules + "/check", headers=headers, json={"text": ""}).status_code == 422

# A rule saved all the same is refused as rejected input, with the same words.
refused = client.post(rules, headers=headers, json={"text": "(@created >= 2017) => old"})
assert refused.status_code == 400, refused.text
assert refused.json()["inputRejected"] is True, refused.text
assert refused.json()["problem"] == "Compare @created with a date (for example @created>=2026-01)", refused.text
assert "Compare @created with a date" in refused.json()["detail"], refused.text
assert client.get(rules, headers=headers).json()["rules"] == []
'''


def test_the_server_says_what_is_wrong_with_a_rule_without_saving_it(tmp_path) -> None:
    environment = dict(os.environ, METALIST_DATA_DIRECTORY=str(tmp_path), METALIST_ENVIRONMENT="production")
    result = subprocess.run([sys.executable, "-c", _CHECK_SCRIPT], env=environment, capture_output=True, encoding="utf-8", timeout=60)
    assert result.returncode == 0, result.stdout + result.stderr
