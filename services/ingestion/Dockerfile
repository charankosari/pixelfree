# Build context: repository root (the crate embeds protocol/schema at compile time).
#   docker build -f services/ingestion/Dockerfile .

FROM rust:1-bookworm AS build
WORKDIR /src
# Cache dependencies separately from sources.
COPY services/ingestion/Cargo.toml services/ingestion/Cargo.lock services/ingestion/
RUN mkdir -p services/ingestion/src \
 && echo 'fn main() {}' > services/ingestion/src/main.rs \
 && touch services/ingestion/src/lib.rs \
 && cd services/ingestion && cargo build --release --locked \
 && rm -rf src target/release/deps/app_analytics_server* target/release/deps/libapp_analytics_server* target/release/app-analytics-server*
COPY protocol/schema protocol/schema
COPY services/ingestion/src services/ingestion/src
RUN cd services/ingestion && cargo build --release --locked

FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=build /src/services/ingestion/target/release/app-analytics-server /app-analytics-server
EXPOSE 8080
ENV BIND_ADDR=0.0.0.0:8080
USER nonroot
ENTRYPOINT ["/app-analytics-server"]
