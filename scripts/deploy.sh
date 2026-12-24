#!/bin/sh
# For the author's server. `activate` puts the version in this folder live or brings the one before back; `undo` takes back an `activate` that
# had to be killed. It runs in the folder of the version: the code, .env with its image and commit, secrets.env with the values. DEPLOY_DIR is Matro's data folder and
# stays where it is: of all that is in it only the database is copied, because only that changes with the schema.
# DEPLOY_DIR/deploy/ holds `current` (path of the live version), `before` (the database, exactly while a version is not checked) and `last`
# (the database from before the last deploy). While `before` is there Matro answers nobody (packages/core/server/http.js), so going back
# loses nothing that a user wrote. It comes and goes by a rename: half a copy must never look like a whole one.
# Killed at any moment, the next run puts it right. Proof: scripts/verify-deploy.sh
set -eu
case "${1:-}" in activate | undo) ;; *) echo 'usage: deploy.sh activate | undo' >&2; exit 2 ;; esac
new=$PWD
project=${COMPOSE_PROJECT_NAME:-matro}
cd "$DEPLOY_DIR"
# The kernel frees the lock when this ends in any way. The CD program knows these words: the commit is not to blame.
exec 9< .
flock -n 9 || { echo 'Another deploy is running' >&2; exit 1; }
old=$(cat deploy/current 2>/dev/null || :)

app() ( # version, arguments of docker compose
  cd "$1" || exit
  shift
  if [ -f secrets.env ]; then # as they are: `--env-file` would read a $ or a quote in a value
    while IFS= read -r line; do export "$line"; done < secrets.env
  fi
  docker compose "$@" < /dev/null
)
# By the name of the project: a version that calls its services differently must stop too, or it writes on while its database is replaced.
# The tunnel stays up, it does not touch the data.
stop() {
  services=$(docker compose -p "$project" ps -a --services) || return
  services=$(echo "$services" | grep -vx cloudflared || :)
  [ -z "$services" ] || docker compose -p "$project" stop $services
}
up() { app "$1" up -d --remove-orphans; }
commit_of() { sed -n 's/^DEPLOY_COMMIT=//p' "$1/.env"; }
serves() { curl -fs -m 3 "$DEPLOY_URL/version.json" | grep -q "\"$(commit_of "$1")\""; }
healthy() {
  for _ in $(seq 40); do
    if serves "$1"; then return 0; fi
    sleep 1
  done
  return 1
}
restore() {
  [ -d deploy/before ] || return 0
  rm -f matro.db matro.db-wal matro.db-shm && cp -p deploy/before/* . && sync && mv -T deploy/before deploy/finished && rm -rf deploy/finished
}
back() {
  # 125: nobody knows what is live, so the CD program runs this again.
  stop && restore || { echo 'could not undo it' >&2; exit 125; }
  if [ -n "$old" ] && up "$old" && healthy "$old"; then
    echo 'the version before is live again, with its data' >&2
  else
    echo 'there is no version before that works' >&2
    return 1
  fi
}
undo() {
  code=$?
  trap '' HUP INT TERM
  if [ "$code" != 0 ]; then
    # A check failed before anything was touched. But when the last run was cut off, nobody is served now and there is something to undo.
    if [ ! -d deploy/before ] && { [ -z "$old" ] || serves "$old"; }; then
      echo 'nothing was changed' >&2
    else
      back || :
    fi
  fi
  exit "$code"
}
trap 'exit 143' HUP INT TERM # stopped from outside, the commit is not to blame
if [ "$1" = undo ]; then
  back
  exit
fi

# An empty folder would become a new Matro without accounts.
[ -f matro.db ] || [ -d deploy/before ] || { echo "error: there is no matro.db in $DEPLOY_DIR" >&2; exit 1; }
if docker ps --filter "volume=$DEPLOY_DIR" --format '{{.Label "com.docker.compose.project"}} {{.Names}}' | grep -v "^$project "; then
  echo 'error: this container uses the data too, stop it first' >&2
  exit 1
fi
trap undo EXIT
# All that can go wrong while the live version still runs.
app "$new" config --quiet
app "$new" pull --quiet --policy missing cloudflared
# The new image with the real mounts and devices. Without this Matro would encode in software and nobody would notice.
app "$new" run --rm --no-deps -T matro sh -c '[ "$MATRO_VIDEO_ENCODER" != h264_nvenc ] ||
  "$MATRO_FFMPEG" -v error -f lavfi -i color=size=640x360:rate=24 -frames:v 1 -c:v h264_nvenc -f null -' || { echo 'error: the new image cannot start or cannot encode with NVENC' >&2; exit 1; }

stop
restore # the last one was cut off
rm -rf deploy/copy deploy/finished
mkdir -p deploy/copy
for file in matro.db matro.db-wal; do [ ! -e "$file" ] || cp -p "$file" deploy/copy/; done
sync
mv -T deploy/copy deploy/before
up "$new"
healthy "$new" || { echo "error: Matro does not answer with $(commit_of "$new")" >&2; app "$new" logs --tail 20 matro >&2; exit 1; }
trap '' HUP INT TERM # it is live from here on
echo "$new" > deploy/current.new
sync
mv deploy/current.new deploy/current
rm -rf deploy/last
mv -T deploy/before deploy/last
