"""Accounts, tokens, and per-user plan isolation (API tests; need PostgreSQL)."""

import uuid
from datetime import UTC, datetime, timedelta

import jwt
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.config import Settings
from app.models import RevokedToken
from app.services.auth import InvalidToken, create_access_token, decode_access_token
from tests.conftest import register


async def test_register_login_and_me(anon_client):
    created = await register(anon_client, "Alice_01", "s3cret-pass")
    assert created["tokenType"] == "bearer" and created["user"]["username"] == "alice_01"

    login = await anon_client.post("/api/auth/login", json={"username": "ALICE_01", "password": "s3cret-pass"})
    assert login.status_code == 200
    token = login.json()["accessToken"]

    me = await anon_client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.json()["username"] == "alice_01"


async def test_oauth2_form_token_endpoint(anon_client):
    await register(anon_client, "form_user", "s3cret-pass")
    response = await anon_client.post("/api/auth/token", data={"username": "form_user", "password": "s3cret-pass"})
    assert response.status_code == 200 and response.json()["accessToken"]


async def test_duplicate_username_conflicts(anon_client):
    await register(anon_client, "dupe_user")
    response = await anon_client.post("/api/auth/register", json={"username": "DUPE_USER", "password": "another-pass"})
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "username_taken"


async def test_wrong_password_and_unknown_user_look_the_same(anon_client):
    await register(anon_client, "carol_99", "right-password")
    wrong = await anon_client.post("/api/auth/login", json={"username": "carol_99", "password": "wrong-password"})
    unknown = await anon_client.post("/api/auth/login", json={"username": "nobody_x", "password": "wrong-password"})
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json()


async def test_weak_credentials_are_rejected(anon_client):
    response = await anon_client.post("/api/auth/register", json={"username": "bob", "password": "short"})
    assert response.status_code == 422


async def test_plan_endpoints_require_a_token(anon_client):
    for method, path in [("get", "/api/plans"), ("post", "/api/plans/demo"), ("post", "/api/interpret-edit")]:
        response = await getattr(anon_client, method)(path, **({"json": {"text": "x"}} if method == "post" else {}))
        assert response.status_code == 401, path
    bad = await anon_client.get("/api/plans", headers={"Authorization": "Bearer not-a-jwt"})
    assert bad.status_code == 401 and bad.json()["error"]["code"] == "invalid_token"


async def test_users_cannot_see_each_others_plans(anon_client):
    alice = {"Authorization": f"Bearer {(await register(anon_client))['accessToken']}"}
    bob = {"Authorization": f"Bearer {(await register(anon_client))['accessToken']}"}
    plan_id = (await anon_client.post("/api/plans/demo", headers=alice)).json()["plan"]["id"]

    assert (await anon_client.get(f"/api/plans/{plan_id}/scene", headers=bob)).status_code == 404
    assert (await anon_client.post(f"/api/plans/{plan_id}/undo", headers=bob)).status_code == 404
    assert all(p["id"] != plan_id for p in (await anon_client.get("/api/plans", headers=bob)).json())
    assert (await anon_client.get(f"/api/plans/{plan_id}/scene", headers=alice)).status_code == 200


async def test_logout_ends_this_login_and_no_other(anon_client):
    """The demo account is shared: one visitor logging out must not throw out the others."""
    here = {"Authorization": f"Bearer {(await register(anon_client, 'shared', 's3cret-pass'))['accessToken']}"}
    login = await anon_client.post("/api/auth/login", json={"username": "shared", "password": "s3cret-pass"})
    elsewhere = {"Authorization": f"Bearer {login.json()['accessToken']}"}

    assert (await anon_client.post("/api/auth/logout", headers=here)).status_code == 204
    ended = await anon_client.get("/api/auth/me", headers=here)  # also for a stolen copy of the token
    assert ended.status_code == 401 and ended.json()["error"]["code"] == "invalid_token"
    assert (await anon_client.post("/api/auth/logout", headers=here)).status_code == 401
    assert (await anon_client.get("/api/auth/me", headers=elsewhere)).status_code == 200


async def test_logged_out_tokens_are_forgotten_once_they_have_expired(anon_client, db_engine):
    old, recent = uuid.uuid4(), uuid.uuid4()
    now = datetime.now(UTC)
    async with async_sessionmaker(db_engine)() as session:
        session.add(RevokedToken(id=old, expires_at=now - timedelta(minutes=1)))
        session.add(RevokedToken(id=recent, expires_at=now + timedelta(hours=1)))
        await session.commit()
    token = (await register(anon_client))["accessToken"]
    await anon_client.post("/api/auth/logout", headers={"Authorization": f"Bearer {token}"})
    async with async_sessionmaker(db_engine)() as session:
        kept = set((await session.execute(select(RevokedToken.id))).scalars())
    assert recent in kept and old not in kept


def test_tokens_last_a_day_and_each_has_its_own_id():
    settings = Settings(_env_file=None, jwt_secret="x" * 40)
    user = uuid.uuid4()
    (first, seconds), (second, _) = create_access_token(user, settings), create_access_token(user, settings)
    assert seconds == 24 * 60 * 60
    tokens = [decode_access_token(token, settings) for token in (first, second)]
    assert {token.user_id for token in tokens} == {user} and tokens[0].id != tokens[1].id
    # Tokens from before logout worked on the server have no id, so they could not be ended: log in again.
    claims = {"sub": str(user), "exp": datetime.now(UTC) + timedelta(days=7)}
    with pytest.raises(InvalidToken, match="jti"):
        decode_access_token(jwt.encode(claims, "x" * 40, algorithm="HS256"), settings)
