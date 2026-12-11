FROM node:24-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl openssh-server \
    && rm -rf /var/lib/apt/lists/* /etc/ssh/ssh_host_*
WORKDIR /sample
COPY experiments/pi_durable/package*.json ./experiments/pi_durable/
RUN npm ci --ignore-scripts --prefix experiments/pi_durable
COPY experiments/install_outbox.sh experiments/outbox_client.mjs ./experiments/
RUN sh experiments/install_outbox.sh /usr/local/bin/outbox
COPY experiments/pi_durable/worker.mjs ./experiments/pi_durable/
