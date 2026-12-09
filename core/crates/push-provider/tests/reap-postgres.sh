# Embedded in the test binary. EOF means all test threads have exited.
set -eu
cat >/dev/null
# Give any Docker create already in flight time to become visible. Normal
# teardown has usually removed everything before the pipe closes.
owned_ids() {
    docker ps -aq --no-trunc \
        --filter label=org.testcontainers.managed-by=testcontainers \
        --filter label=jp.golia.sentori.test=push-provider \
        --filter "label=jp.golia.sentori.run=$1"
}
for delay in 0 1 2; do
    sleep "$delay"
    ids=$(owned_ids "$1")
    for id in $ids; do
        docker rm -fv "$id" >/dev/null || continue
    done
done
remaining=$(owned_ids "$1")
if [ -n "$remaining" ]; then
    echo "Postgres fixture cleanup failed for run $1: $remaining" >&2
    exit 1
fi
