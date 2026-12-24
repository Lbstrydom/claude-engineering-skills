# The gateway of docs/plans/ces-benchmark.md §2.5: the sealed rig's only way out, and the only place the keys are mounted.
# Build context: a temporary folder holding only the files in rig.mjs `GATEWAY_FILES`, the free checks' stub-provider.mjs among them (no other repo file, no secret).
# Node 22.18 or later is required: gateway.mjs starts itself through `import.meta.main`.
FROM node:22.20.0-slim
RUN mkdir -p /app /data && chown node:node /data
COPY gemini-usage.mjs /app/
COPY ces-benchmark /app/ces-benchmark
ENV CES_BENCH_LOG=/data/calls.jsonl
USER node
WORKDIR /app
CMD ["node", "/app/ces-benchmark/gateway.mjs"]
