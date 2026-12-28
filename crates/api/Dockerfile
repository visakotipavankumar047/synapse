# syntax=docker/dockerfile:1
FROM rust:1.100-bookworm AS build
WORKDIR /workspace
COPY Cargo.toml Cargo.lock ./
COPY crates/ ./crates/
ARG TARGETARCH
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/usr/local/cargo/git,sharing=locked \
    --mount=type=cache,id=synapse-rust-${TARGETARCH},target=/workspace/target,sharing=locked \
    cargo build --locked --release --package synapse-api --bin synapse-api --jobs 2 \
    && install -Dm755 target/release/synapse-api /out/synapse-api

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl sqlite3 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 synapse \
    && useradd --uid 10001 --gid synapse --no-create-home synapse \
    && install -d -m 0750 -o synapse -g synapse /data \
    && install -m 0640 -o synapse -g synapse /dev/null /data/.gitkeep
COPY --from=build /out/synapse-api /usr/local/bin/synapse-api
USER 10001:10001
EXPOSE 8080
CMD ["sh", "-c", "if [ -n \"${PORT:-}\" ]; then export SYNAPSE_API_BIND=\"0.0.0.0:$PORT\"; db_default=/tmp/synapse.db; else db_default=/data/synapse.db; fi; export DATABASE_PATH=\"${DATABASE_PATH:-$db_default}\" SYNAPSE_API_BIND=\"${SYNAPSE_API_BIND:-0.0.0.0:8080}\"; exec synapse-api"]
