# Image du serveur (API et pages), construite et lancée par docker compose.

# Même version de Rust dans .github/workflows/tests.yml (tests unitaires).
FROM rust:1.99-slim-trixie AS build
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src src
COPY migrations migrations
# Dépendances et compilation gardées en cache : seul ce qui a changé est recompilé.
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/build/target \
    cargo build --release \
 && cp target/release/stocks /usr/local/bin/stocks

# Écrans Vue (front/), servis sous /ecrans. Même version de Node dans .github/workflows/tests.yml.
FROM node:24-slim AS ecrans
WORKDIR /front
COPY front/package.json front/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY front ./
RUN npm run construire

FROM debian:trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /usr/local/bin/stocks /usr/local/bin/
COPY web web
COPY --from=ecrans /front/dist ecrans
ENV DATABASE_URL="host=db user=stocks password=stocks_dev dbname=stocks"
CMD ["stocks", "--hote", "0.0.0.0", "--web", "/app/web", "--ecrans", "/app/ecrans", "--port-hl7", "2575"]
