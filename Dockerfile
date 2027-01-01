# syntax=docker/dockerfile:1
# One image: FastAPI backend (+ LibreDWG) serving the built React SPA. Build context = repo root.

# ---- Stage 1: build LibreDWG (provides `dwg2dxf` for DWG -> DXF conversion) ----------------
FROM python:3.12-slim-trixie AS libredwg
ARG LIBREDWG_VERSION=0.14
# Files compiled at once; empty = one per processor core. Some take 1.3 GB of memory each.
ARG LIBREDWG_JOBS=
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential ca-certificates curl xz-utils pkg-config \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN curl -fsSL "https://ftp.gnu.org/gnu/libredwg/libredwg-${LIBREDWG_VERSION}.tar.xz" | tar -xJ --strip-components=1
RUN ./configure --prefix=/opt/libredwg --disable-bindings --disable-static \
 && make -j"${LIBREDWG_JOBS:-$(nproc)}" \
 && make install-strip

# ---- Stage 2: build the frontend (static files incl. /furniture/*.glb) ------------------------
FROM node:22-alpine AS frontend
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
# The viewer bundles the scene fixtures from ../contracts (src/viewer/fixtures.ts).
COPY contracts/ /contracts/
RUN npm run build

# ---- Stage 3: runtime --------------------------------------------------------------------------
FROM python:3.12-slim-trixie AS runtime
COPY --from=ghcr.io/astral-sh/uv:0.11.28 /uv /usr/local/bin/uv
COPY --from=libredwg /opt/libredwg /opt/libredwg

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PROJECT_ENVIRONMENT=/app/.venv \
    PATH="/app/.venv/bin:/opt/libredwg/bin:${PATH}" \
    LD_LIBRARY_PATH=/opt/libredwg/lib \
    STATIC_DIR=/app/static \
    DETECTOR_MODEL_PATH=/app/detector/furniture-v4.onnx

WORKDIR /app
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
# Furniture detector for picture and PDF plans (non-commercial licence: detector/models/README.md).
COPY detector/models/furniture-v4.onnx /app/detector/furniture-v4.onnx
COPY backend/ ./
COPY --from=frontend /web/dist /app/static

RUN useradd --create-home --uid 1000 app && dwg2dxf --version
USER app

EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=5s --start-period=90s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4)"
# Migrate, seed (idempotent; never blocks startup), then serve. X-Forwarded-For is believed from proxies on
# private networks only, and read from the right: the first public address is the visitor. With '*', anyone
# could send a made-up address and get around the limits per visitor.
CMD ["sh", "-c", "alembic upgrade head && (python scripts/seed.py || echo 'Seed failed; continuing') && exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --proxy-headers --forwarded-allow-ips ${FORWARDED_ALLOW_IPS:-127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7}"]
