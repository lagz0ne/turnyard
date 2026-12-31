# What an agent finds in its container. A project can name its own image: start it FROM this one.
FROM oven/bun:1.5.0 AS bun

FROM node:24-trixie
RUN apt-get update && apt-get install -y --no-install-recommends ripgrep socat && rm -rf /var/lib/apt/lists/*
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s bun /usr/local/bin/bunx
