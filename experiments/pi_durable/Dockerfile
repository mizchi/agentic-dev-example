FROM alpine:3.23 AS download
RUN apk add --no-cache ca-certificates curl
COPY experiments/install_outbox.sh /tmp/install_outbox.sh
RUN sh /tmp/install_outbox.sh /usr/local/bin/outbox

FROM alpine:3.23 AS server
RUN apk add --no-cache openssh-server \
    && adduser -D -s /bin/sh outbox \
    && passwd -d outbox
COPY --from=download /usr/local/bin/outbox /usr/local/bin/outbox

FROM node:24-bookworm-slim AS worker
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssh-client \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /sample
COPY experiments/pi_durable/package*.json ./experiments/pi_durable/
RUN npm ci --ignore-scripts --no-audit --no-fund --cache /tmp/npm --prefix experiments/pi_durable \
    && rm -rf /tmp/npm
COPY --from=download /usr/local/bin/outbox /usr/local/bin/outbox
COPY experiments/outbox_client.mjs ./experiments/
COPY experiments/pi_durable/worker.mjs ./experiments/pi_durable/
