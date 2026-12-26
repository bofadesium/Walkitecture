"""Shared OpenAI access for the LLM steps (one place to configure, to limit, and to mock in tests)."""

import base64
import logging
from datetime import UTC, date, datetime

from openai import AsyncOpenAI, OpenAIError
from pydantic import BaseModel, ValidationError

from app.config import Settings

logger = logging.getLogger(__name__)

MAX_PROMPT_CHARS = 300_000  # about 100,000 tokens. The example plans need 10,000 characters.


class LLMUnavailable(Exception):
    """No API key configured, today's calls are used up, or the LLM call failed. Maps to HTTP 503
    `llm_unavailable`; the pipeline and the chat go on with the rules."""


class DailyBudget:
    """Counts the server's LLM calls per day (UTC), so that nobody can run up the bill. In this process only, like
    the rate limits: a restart starts a new count."""

    def __init__(self) -> None:
        self.day: date | None = None
        self.calls = 0

    def spend(self, limit: int, today: date | None = None) -> None:
        """Count one call, or raise LLMUnavailable when today's `limit` (0: none) is used up."""
        today = today or datetime.now(UTC).date()
        if today != self.day:
            self.day, self.calls = today, 0
        if limit and self.calls >= limit:
            raise LLMUnavailable("The server has used its AI calls for today; they start again at midnight UTC.")
        self.calls += 1
        if self.calls == limit:
            logger.warning("Today's %d LLM calls (LLM_DAILY_CALLS) are used up: rules only until midnight UTC.", limit)


budget = DailyBudget()

OPENAI_URL = "https://api.openai.com/v1"


def make_client(settings: Settings) -> AsyncOpenAI:
    """A client for one LLM call, which counts towards the day's budget. Every LLM step gets its client here."""
    if not settings.openai_api_key:
        raise LLMUnavailable("No OPENAI_API_KEY is configured on the server.")
    budget.spend(settings.llm_daily_calls)
    return AsyncOpenAI(
        api_key=settings.openai_api_key,
        base_url=settings.openai_base_url or OPENAI_URL,
        timeout=settings.openai_timeout_s,
        max_retries=settings.openai_max_retries,
    )


def checked_prompt(prompt: str) -> str:
    """`prompt`, or LLMUnavailable when it is so long that one call would be expensive (a crafted or huge plan)."""
    if len(prompt) > MAX_PROMPT_CHARS:
        raise LLMUnavailable("This plan is too large for the AI to read.")
    return prompt


def completion_options(settings: Settings) -> dict:
    """Extra chat-completion arguments shared by every LLM call (reasoning effort for gpt-5* models)."""
    return {"reasoning_effort": settings.openai_reasoning_effort} if settings.openai_reasoning_effort else {}


async def structured[T: BaseModel](
    settings: Settings,
    system: str,
    user: str,
    schema: type[T],
    client: AsyncOpenAI | None = None,
    images: list[bytes] | None = None,
) -> T:
    """One structured-output completion (optionally with PNG images for a vision model); any failure becomes
    LLMUnavailable."""
    user = checked_prompt(user)
    client = client or make_client(settings)
    content: str | list[dict] = user
    if images:
        content = [{"type": "text", "text": user}] + [
            {"type": "image_url",
             "image_url": {"url": "data:image/png;base64," + base64.b64encode(png).decode(), "detail": "high"}}
            for png in images
        ]  # fmt: skip
    try:
        completion = await client.chat.completions.parse(
            model=settings.openai_model,
            messages=[{"role": "system", "content": system}, {"role": "user", "content": content}],
            response_format=schema,
            **completion_options(settings),
        )
    except (OpenAIError, ValidationError, ValueError) as exc:
        raise LLMUnavailable(f"The LLM request failed: {type(exc).__name__}: {exc}") from exc
    message = completion.choices[0].message
    if message.parsed is None:
        raise LLMUnavailable(f"The LLM returned no usable answer ({message.refusal or 'empty response'}).")
    return message.parsed
