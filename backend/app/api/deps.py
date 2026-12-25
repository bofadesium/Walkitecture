"""Shared FastAPI dependencies."""

import math
from typing import Annotated

from fastapi import Depends, Request
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.errors import ApiError
from app.config import Settings, get_settings
from app.db import get_session
from app.models import RevokedToken, User
from app.services.auth import AccessToken, InvalidToken, decode_access_token
from app.services.rate_limit import HOUR_S, WINDOW_S, limiter, visitor

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/token", auto_error=False)

SessionDep = Annotated[AsyncSession, Depends(get_session)]
SettingsDep = Annotated[Settings, Depends(get_settings)]


async def get_token(
    session: SessionDep, settings: SettingsDep, token: Annotated[str | None, Depends(oauth2_scheme)]
) -> AccessToken:
    """The request's access token: signed by us, not expired and not logged out."""
    if not token:
        raise ApiError(401, "not_authenticated", "Log in and send 'Authorization: Bearer <token>'.")
    try:
        access = decode_access_token(token, settings)
    except InvalidToken as exc:
        raise ApiError(401, "invalid_token", "The access token is invalid or expired.") from exc
    if await session.get(RevokedToken, access.id) is not None:
        raise ApiError(401, "invalid_token", "This login has ended. Log in again.")
    return access


CurrentToken = Annotated[AccessToken, Depends(get_token)]


async def get_current_user(session: SessionDep, token: CurrentToken) -> User:
    user = await session.get(User, token.user_id)
    if user is None:
        raise ApiError(401, "invalid_token", "The account for this token no longer exists.")
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]


def rate_limited(bucket: str, setting: str, window: float = WINDOW_S):
    """Dependency: at most `settings.<setting>` requests per `window` seconds per visitor (IP) for this bucket."""

    async def check(request: Request, settings: SettingsDep) -> None:
        limit = getattr(settings, setting)
        if limit <= 0:
            return
        client = visitor(request.client.host) if request.client else "unknown"
        retry_after = limiter.hit(f"{bucket}:{client}", limit, window)
        if retry_after is not None:
            seconds = max(1, math.ceil(retry_after))
            wait = f"{seconds} s" if seconds < 120 else f"{math.ceil(seconds / 60)} minutes"
            raise ApiError(
                429, "rate_limited", f"Too many attempts. Try again in {wait}.",
                headers={"Retry-After": str(seconds)},
            )  # fmt: skip

    return Depends(check)


# These cost money (LLM calls) or minutes of CPU, so every route that starts them shares a limit per hour.
upload_limited = rate_limited("upload", "upload_rate_limit", HOUR_S)
ai_limited = rate_limited("ai", "ai_rate_limit", HOUR_S)
