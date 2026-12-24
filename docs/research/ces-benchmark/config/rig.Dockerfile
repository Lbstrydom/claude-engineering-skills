# The sealed rig of docs/plans/ces-benchmark.md (D9): the unmodified SlopCodeBench harness, the pinned problems and a
# private Docker daemon. Third-party code runs here and nowhere else. It is never given a key.
FROM python:3.12-slim-trixie
ARG HARNESS_COMMIT
ARG PROBLEMS_COMMIT
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git docker.io docker-cli iptables procps \
 && rm -rf /var/lib/apt/lists/* \
 && pip install --no-cache-dir uv==0.9.18
# uid 1000 matches the `agent` user of the harness's own images, so mounted folders stay writable on both sides.
RUN useradd -m -u 1000 -s /bin/bash bench && usermod -aG docker bench && mkdir -p /bench && chown bench:bench /bench
USER bench
WORKDIR /bench
RUN git clone -q https://github.com/SprocketLab/slop-code-bench harness \
 && git -C harness checkout -q "$HARNESS_COMMIT" \
 && git clone -q https://github.com/gabeorlanski/scb-problems problems \
 && git -C problems checkout -q "$PROBLEMS_COMMIT" \
 && cd harness && uv sync --frozen
# The scorer calls `uv run` inside the harness folder. Without these two, uv would replace the harness's locked packages.
ENV UV_FROZEN=1 UV_NO_SYNC=1
USER root
COPY rig-entry.sh /usr/local/bin/rig-entry
RUN chmod 0755 /usr/local/bin/rig-entry
CMD ["rig-entry"]
