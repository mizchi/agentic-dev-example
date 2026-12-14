#!/bin/sh
set -eu

cd "$(dirname "$0")/../.."
scratch=$(mktemp -d)
run="outbox-pi-$(basename "$scratch" | tr '[:upper:].' '[:lower:]-')"
server_image="$run-server-image"
worker_image="$run-worker-image"
server="$run-server"
worker="$run-worker"
replay="$run-replay"
next_worker="$run-next"
volume="$run-state"

cleanup() {
  docker rm -f "$worker" "$replay" "$next_worker" "$server" >/dev/null 2>&1 || :
  docker network rm "$run" >/dev/null 2>&1 || :
  docker volume rm "$volume" >/dev/null 2>&1 || :
  docker image rm "$server_image" "$worker_image" >/dev/null 2>&1 || :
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

dockerfile=experiments/pi_durable/Dockerfile
docker build -f "$dockerfile" --target server -t "$server_image" .
docker build -f "$dockerfile" --target worker -t "$worker_image" .
docker image inspect --format '{{index .RepoTags 0}} {{.Size}} bytes' "$server_image" "$worker_image"
docker network create --internal "$run" >/dev/null
docker volume create "$volume" >/dev/null

docker run -d --name "$server" --network "$run" --network-alias outbox "$server_image" sh -ec '
  mkdir -p /run/sshd /run/keys
  install -d -m 700 -o outbox -g outbox /run/outbox
  ssh-keygen -q -t ed25519 -N "" -f /run/keys/host
  exec /usr/sbin/sshd -D -e -o HostKey=/run/keys/host \
    -o AuthorizedKeysFile=/run/keys/authorized_keys \
    -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o PermitRootLogin=no
' >/dev/null
wait_for docker exec "$server" test -s /run/keys/host.pub

mkdir -m 700 "$scratch/ssh"
ssh-keygen -q -t ed25519 -N '' -f "$scratch/ssh/id_ed25519"
printf 'restrict,command="/usr/local/bin/outbox serve /run/outbox pi-worker worker_received" ' > "$scratch/authorized_keys"
cat "$scratch/ssh/id_ed25519.pub" >> "$scratch/authorized_keys"
docker cp "$scratch/authorized_keys" "$server:/run/keys/authorized_keys"
docker exec "$server" chown root:root /run/keys/authorized_keys
docker exec "$server" chmod 644 /run/keys/authorized_keys
printf 'outbox ' > "$scratch/ssh/known_hosts"
docker exec "$server" cat /run/keys/host.pub >> "$scratch/ssh/known_hosts"

make_worker() {
  name=$1
  shift
  docker create --name "$name" --network "$run" --mount "source=$volume,target=/state" \
    -e PI_DURABLE_DB=/state/session.sqlite "$worker_image" sh -ec '
      chown -R root:root /root/.ssh
      chmod 700 /root/.ssh
      chmod 600 /root/.ssh/known_hosts /root/.ssh/id_ed25519
      exec npm --silent run pi-worker -- outbox@outbox pi-worker "$@"
    ' sh "$@" >/dev/null
  docker cp "$scratch/ssh" "$name:/root/.ssh"
}

publish() {
  printf '{"op":"publish","actor":"main","details":{"type":"%s","target":"pi-worker"}}\n' "$1" |
    docker exec -i --user outbox "$server" outbox local /run/outbox >/dev/null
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
  docker exec -i "$worker" ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes outbox@outbox |
  rg -q '"type":"worker_ready"'
publish repair_requested
wait_for worker_has_logged STORED
first=$(docker logs "$worker" 2>/dev/null | rg '^STORED ')
docker kill "$worker" >/dev/null
test "$(docker wait "$worker")" = 137

make_worker "$replay"
second=$(docker start -a "$replay" | rg '^STORED ')
test "$second" = "$first"
printf '%s\n' '{"op":"snapshot"}' |
  docker exec -i --user outbox "$server" outbox local /run/outbox |
  node --input-type=module -e '
  import assert from "node:assert/strict";
  import { readFileSync } from "node:fs";
  const { events } = JSON.parse(readFileSync(0, "utf8"));
  const receipts = events.filter(event => event.type === "worker_received");
  assert.equal(receipts.length, 1);
  const [receipt] = receipts;
  const expected = JSON.parse(process.argv[1]);
  assert.equal(receipt.actor, "pi-worker");
  assert.equal(receipt.event_id, expected.event_id);
  assert.equal(receipt.submission_id, expected.submission_id);
  console.log("PASS: the replacement worker reused the durable submission and published its receipt over SSH");
' "${first#STORED }"

make_worker "$next_worker"
repair_count=1
while [ "$repair_count" -lt 21 ]; do
  publish repair_requested
  docker start -a "$next_worker" >/dev/null
  repair_count=$((repair_count + 1))
done
printf '%s\n' '{"op":"snapshot"}' |
  docker exec -i --user outbox "$server" outbox local /run/outbox |
  node --input-type=module -e '
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    const { events } = JSON.parse(readFileSync(0, "utf8"));
    const repairs = events.filter(event => event.actor === "main" && event.type === "repair_requested");
    const receipts = events.filter(event => event.actor === "pi-worker" && event.type === "worker_received");
    assert.equal(repairs.length, 21);
    assert.deepEqual(receipts.map(receipt => receipt.event_id), repairs.map(repair => repair.id));
    assert.equal(new Set(receipts.map(receipt => receipt.submission_id)).size, repairs.length);
    console.log("PASS: all 21 repairs received one receipt each, with a distinct durable submission");
  '
