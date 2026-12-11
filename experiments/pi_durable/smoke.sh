#!/bin/sh
set -eu

cd "$(dirname "$0")/../.."
scratch=$(mktemp -d)
run="outbox-pi-$(basename "$scratch" | tr '[:upper:].' '[:lower:]-')"
image="$run-image"
server="$run-server"
worker="$run-worker"
replay="$run-replay"
volume="$run-state"

cleanup() {
  docker rm -f "$worker" "$replay" "$server" >/dev/null 2>&1 || :
  docker network rm "$run" >/dev/null 2>&1 || :
  docker volume rm "$volume" >/dev/null 2>&1 || :
  docker image rm "$image" >/dev/null 2>&1 || :
  rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

wait_for() {
  attempt=0
  until "$@"; do
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 30 ]; then
      echo "Timed out waiting for $*" >&2
      docker logs "$server" >&2 || :
      docker logs "$worker" >&2 || :
      exit 1
    fi
    sleep 1
  done
}

docker build -f experiments/pi_durable/Dockerfile -t "$image" .
docker network create --internal "$run" >/dev/null
docker volume create "$volume" >/dev/null

docker run -d --name "$server" --network "$run" --network-alias outbox "$image" sh -ec '
  mkdir -p /run/sshd /run/keys
  install -d -m 700 -o node -g node /run/outbox
  passwd -d node >/dev/null
  ssh-keygen -q -t ed25519 -N "" -f /run/keys/host
  exec /usr/sbin/sshd -D -e -o HostKey=/run/keys/host \
    -o AuthorizedKeysFile=/run/keys/authorized_keys -o UsePAM=no \
    -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o PermitRootLogin=no
' >/dev/null
wait_for docker exec "$server" test -s /run/keys/host.pub

mkdir -m 700 "$scratch/ssh"
ssh-keygen -q -t ed25519 -N '' -f "$scratch/ssh/identity"
printf 'restrict,command="/usr/local/bin/node /sample/lib/outbox/serve.mjs /run/outbox pi-worker worker_received" ' > "$scratch/authorized_keys"
cat "$scratch/ssh/identity.pub" >> "$scratch/authorized_keys"
docker cp "$scratch/authorized_keys" "$server:/run/keys/authorized_keys"
docker exec "$server" chown root:root /run/keys/authorized_keys
docker exec "$server" chmod 644 /run/keys/authorized_keys
printf 'outbox ' > "$scratch/ssh/known_hosts"
docker exec "$server" cat /run/keys/host.pub >> "$scratch/ssh/known_hosts"
cat > "$scratch/ssh/config" <<'CONFIG'
Host outbox
  User node
  IdentityFile ~/.ssh/identity
  IdentitiesOnly yes
  StrictHostKeyChecking yes
CONFIG
chmod 600 "$scratch/ssh/config" "$scratch/ssh/known_hosts"

make_worker() {
  name=$1
  shift
  docker create --name "$name" --network "$run" --mount "source=$volume,target=/state" \
    -e AGENT_OUTBOX_SSH=outbox "$image" sh -ec '
      chown -R root:root /root/.ssh
      chmod 700 /root/.ssh
      chmod 600 /root/.ssh/config /root/.ssh/known_hosts /root/.ssh/identity
      exec node experiments/pi_durable/worker.mjs "$@"
    ' sh "$@" >/dev/null
  docker cp "$scratch/ssh" "$name:/root/.ssh"
}

publish() {
  docker exec --user node "$server" node --input-type=module -e '
    import { openLocalOutbox } from "./lib/outbox/local.mjs";
    openLocalOutbox("/run/outbox").publish("main", { type: process.argv[1], target: "pi-worker" });
  ' "$1"
}

worker_has_logged() {
  if [ "$(docker inspect -f '{{.State.Running}}' "$worker")" != true ]; then
    docker logs "$worker" >&2
    exit 1
  fi
  docker logs "$worker" 2>/dev/null | rg -q "^$1"
}

publish worker_ready
make_worker "$worker" --wait-for-crash
docker start "$worker" >/dev/null
wait_for worker_has_logged SUBSCRIBED
printf '%s\n' '{"op":"snapshot"}' |
  docker exec -i "$worker" ssh -T -o BatchMode=yes outbox |
  rg -q '"type":"worker_ready"'
publish repair_requested
wait_for worker_has_logged STORED
first=$(docker logs "$worker" 2>/dev/null | rg '^STORED ')
docker kill "$worker" >/dev/null
test "$(docker wait "$worker")" = 137

make_worker "$replay"
second=$(docker start -a "$replay" | rg '^STORED ')
test "$second" = "$first"
docker exec --user node "$server" node --input-type=module -e '
  import assert from "node:assert/strict";
  import { openLocalOutbox } from "./lib/outbox/local.mjs";
  const { events } = openLocalOutbox("/run/outbox").snapshot();
  const receipts = events.filter(event => event.type === "worker_received");
  assert.equal(receipts.length, 1);
  const [receipt] = receipts;
  const expected = JSON.parse(process.argv[1]);
  assert.equal(receipt.actor, "pi-worker");
  assert.equal(receipt.event_id, expected.event_id);
  assert.equal(receipt.submission_id, expected.submission_id);
  console.log("PASS: the replacement worker reused the durable submission and published its receipt over SSH");
' "${first#STORED }"
