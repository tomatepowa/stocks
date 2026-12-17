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

FROM debian:trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /usr/local/bin/stocks /usr/local/bin/
COPY web web
ENV DATABASE_URL="host=db user=stocks password=stocks_dev dbname=stocks"
CMD ["stocks", "--hote", "0.0.0.0", "--web", "/app/web", "--port-hl7", "2575"]
