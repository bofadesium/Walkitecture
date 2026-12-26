"""What one visitor, one account, one request and one day may cost (config.py, api/deps.py, llm.py, body_limit.py)."""

import re
from datetime import date
from pathlib import Path
from types import SimpleNamespace

import pytest
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from app.api.body_limit import MAX_JSON_BYTES
from app.config import Settings
from app.schemas.building import Building
from app.services import llm, pipeline
from app.services.interpreter import interpret_edit
from app.services.rate_limit import HOUR_S, SlidingWindowLimiter, limiter, visitor
from app.services.sample_plan import build_demo_dxf
from tests.conftest import register

KEYED = Settings(_env_file=None, openai_api_key="sk-test")


@pytest.fixture(autouse=True)
def fresh_counters(monkeypatch):
    monkeypatch.setattr(llm, "budget", llm.DailyBudget())
    limiter.reset()
    yield
    limiter.reset()


@pytest.fixture
def configure(client, settings):
    """Change the API's settings for one test: configure(max_plans_per_user=1)."""
    from app.config import get_settings
    from app.main import app

    def change(**overrides) -> None:
        app.dependency_overrides[get_settings] = lambda: settings.model_copy(update=overrides)

    return change


def dxf(name: str = "plan.dxf") -> dict:
    return {"file": (name, build_demo_dxf())}


# --- Per visitor ------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("host", "counts_as"),
    [
        ("203.0.113.7", "203.0.113.7"),
        ("2001:db8:1:2:aaaa::1", "2001:db8:1:2::/64"),  # any address of a customer's network is the same visitor
        ("2001:db8:1:2:bbbb::9", "2001:db8:1:2::/64"),
        ("2001:db8:1:3::1", "2001:db8:1:3::/64"),
        ("::ffff:203.0.113.7", "203.0.113.7"),
        ("testclient", "testclient"),
    ],
)
def test_who_counts_as_one_visitor(host, counts_as):
    assert visitor(host) == counts_as


def test_a_busy_login_limit_does_not_forget_the_hourly_ones(monkeypatch):
    from app.services import rate_limit

    monkeypatch.setattr(rate_limit, "MAX_KEYS", 2)
    window = SlidingWindowLimiter()
    assert window.hit("upload:a", 1, HOUR_S, now=0) is None
    for i in range(5):  # over MAX_KEYS: old keys are pruned
        window.hit(f"login:{i}", 10, now=600)
    assert window.hit("upload:a", 1, HOUR_S, now=601) == pytest.approx(HOUR_S - 601)


async def test_uploads_and_retries_share_an_hourly_limit_per_visitor(auth_client, configure):
    configure(upload_rate_limit=2)
    first = await auth_client.post("/api/plans", files=dxf())
    retry = await auth_client.post(f"/api/plans/{first.json()['id']}/process")
    assert (first.status_code, retry.status_code) == (201, 202)

    auth_client.headers["Authorization"] = f"Bearer {(await register(auth_client))['accessToken']}"
    blocked = await auth_client.post("/api/plans", files=dxf())  # a new account doesn't help
    assert blocked.status_code == 429 and 3500 < int(blocked.headers["retry-after"]) <= 3600
    assert blocked.json()["error"]["message"] == "Too many attempts. Try again in 60 minutes."
    assert (await auth_client.get("/api/plans")).status_code == 200  # looking around costs nothing


async def test_chat_edits_classify_and_review_share_an_hourly_limit(auth_client, configure, demo_building):
    configure(ai_rate_limit=1)
    body = {"text": "Set the ceiling to 3 meters", "model": demo_building.model_dump(mode="json", by_alias=True)}
    assert (await auth_client.post("/api/interpret-edit", json=body)).status_code == 200
    assert (await auth_client.post("/api/interpret-edit", json=body)).status_code == 429
    for route in ("classify", "review"):
        blocked = await auth_client.post(f"/api/plans/00000000-0000-0000-0000-000000000000/{route}")
        assert blocked.status_code == 429, route


# --- Per account ------------------------------------------------------------------------------------


async def test_an_account_can_only_keep_so_many_plans(auth_client, configure):
    configure(max_plans_per_user=2)
    first = await auth_client.post("/api/plans/demo")
    assert first.status_code == 201
    assert (await auth_client.post("/api/plans?parse=false", files=dxf())).status_code == 201
    for full in (await auth_client.post("/api/plans/demo"), await auth_client.post("/api/plans", files=dxf())):
        assert full.status_code == 409 and full.json()["error"]["code"] == "too_many_plans"

    await auth_client.delete(f"/api/plans/{first.json()['plan']['id']}")
    assert (await auth_client.post("/api/plans?parse=false", files=dxf())).status_code == 201


# --- Per day: the OpenAI bill -----------------------------------------------------------------------


def test_the_daily_budget_starts_again_every_day():
    budget = llm.DailyBudget()
    christmas, next_day = date(2026, 12, 25), date(2026, 12, 26)
    budget.spend(2, christmas)
    budget.spend(2, christmas)
    with pytest.raises(llm.LLMUnavailable, match="for today"):
        budget.spend(2, christmas)
    budget.spend(2, next_day)
    assert budget.calls == 1
    for _ in range(5):
        budget.spend(0, next_day)  # 0: no limit


def answering(parsed) -> SimpleNamespace:
    """An OpenAI client that always answers `parsed`."""

    async def parse(**_kwargs):
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(parsed=parsed, refusal=None))])

    return SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))


async def test_every_llm_step_counts_and_the_chat_goes_on_with_the_rules(monkeypatch, demo_building):
    from app.services.interpreter import _LLMEdit

    edit = _LLMEdit(
        operation="set_ceiling_height", target_id=None, factor=None, width=None, height=2.5, offset=None,
        explanation="", clarification=None,
    )  # fmt: skip
    monkeypatch.setattr(llm, "AsyncOpenAI", lambda **_: answering(edit))
    settings = KEYED.model_copy(update={"llm_daily_calls": 1})
    text = "Set the ceiling to 3 meters"
    assert (await interpret_edit(text, None, demo_building, settings)).source == "openai"
    second = await interpret_edit(text, None, demo_building, settings)
    assert second.source == "rules" and second.command.parameters.height == 3
    assert "AI calls for today" in second.notes[0]


async def test_uploads_go_on_with_the_rules_when_the_budget_is_used_up(settings):
    """No request leaves the server: a real one would fail differently (the key is made up)."""
    llm.budget.spend(1)
    spent = settings.model_copy(update={"openai_api_key": "sk-test", "llm_daily_calls": 1})
    built = await pipeline.build_model(build_demo_dxf(), None, spent, ai=True)
    assert built.error is None and built.result.building.walls
    assert built.report.ai == "unavailable" and any("AI calls for today" in note for note in built.report.notes)


async def test_classify_says_why_it_is_unavailable(auth_client, configure):
    plan = (await auth_client.post("/api/plans/demo")).json()["plan"]
    llm.budget.spend(1)
    configure(openai_api_key="sk-test", llm_daily_calls=1)
    response = await auth_client.post(f"/api/plans/{plan['id']}/classify")
    assert response.status_code == 503 and "AI calls for today" in response.json()["error"]["message"]


# --- Per request ------------------------------------------------------------------------------------


async def test_a_huge_building_never_reaches_the_ai(demo_building):
    walls = [demo_building.walls[0].model_copy(update={"id": f"wall_{i}"}) for i in range(8000)]
    huge = Building(ceiling_height=3, walls=walls)
    result = await interpret_edit("Set the ceiling to 3 meters", None, huge, KEYED)
    assert result.source == "rules" and "too large for the AI" in result.notes[0]
    assert llm.budget.calls == 0


async def test_big_requests_are_refused_before_they_are_read(auth_client, settings):
    big = b'{"text": "' + b"x" * MAX_JSON_BYTES + b'"}'

    async def in_pieces():
        for start in range(0, len(big), 65536):
            yield big[start : start + 65536]

    json_type = {"content-type": "application/json"}
    refused = await auth_client.post("/api/interpret-edit", content=big, headers=json_type)
    assert refused.status_code == 413 and refused.json()["error"]["code"] == "body_too_large"
    refused = await auth_client.post("/api/interpret-edit", content=in_pieces(), headers=json_type)  # without a length
    assert refused.status_code == 413

    too_big = bytes(settings.max_upload_bytes + 100_000)
    refused = await auth_client.post("/api/plans", files={"file": ("big.dwg", too_big)})
    assert refused.status_code == 413 and refused.json()["error"]["code"] == "file_too_large"
    just_over = bytes(settings.max_upload_bytes + 1)  # the route's own, exact limit
    refused = await auth_client.post("/api/plans", files={"file": ("big.dwg", just_over)})
    assert refused.status_code == 413 and refused.json()["error"]["code"] == "file_too_large"


@pytest.mark.parametrize(
    ("setting", "expected"),
    [("", "https://api.openai.com/v1/"), ("https://api.greenpt.ai/v1", "https://api.greenpt.ai/v1/")],
)
def test_llm_calls_go_to_the_configured_service(setting, expected, monkeypatch):
    # The OpenAI library would take an empty variable as the address, so the app must always pass one.
    monkeypatch.setenv("OPENAI_BASE_URL", "")
    client = llm.make_client(Settings(openai_api_key="test", openai_base_url=setting, llm_daily_calls=0))
    assert str(client.base_url) == expected


@pytest.mark.parametrize(
    ("peer", "header", "expected"),
    [
        ("172.18.0.1", "198.51.100.7", "198.51.100.7"),  # through a proxy
        ("172.18.0.1", "203.0.113.9, 198.51.100.7", "198.51.100.7"),  # the visitor made up the first one
        ("172.18.0.1", "10.0.0.5, 198.51.100.7", "198.51.100.7"),
        ("198.51.100.7", "203.0.113.9", "198.51.100.7"),  # no proxy: the header is ignored
    ],
)
async def test_a_made_up_address_is_not_believed(peer, header, expected):
    """The server is started with the Dockerfile's list of trusted proxies."""
    command = (Path(__file__).parents[2] / "Dockerfile").read_text()
    trusted = re.search(r"FORWARDED_ALLOW_IPS:-([^}]+)}", command).group(1)
    seen = {}

    async def app(scope, receive, send):
        seen["client"] = scope["client"][0]

    scope = {"type": "http", "client": (peer, 1234), "headers": [(b"x-forwarded-for", header.encode())]}
    await ProxyHeadersMiddleware(app, trusted_hosts=trusted)(scope, None, None)
    assert seen["client"] == expected
