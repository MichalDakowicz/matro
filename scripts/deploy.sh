#!/bin/sh
# For the author's server. `activate` puts the version in this folder live or brings the one before back; `undo` takes back an `activate` that
# had to be killed. It runs in the folder of the version: the code, .env with its image and commit, secrets.env with the values. DEPLOY_DIR is Matro's data folder and
# stays where it is: of all that is in it only the database is copied, because only that changes with the schema.
# DEPLOY_DIR/deploy/ holds
#   current   path of the live version
#   started   there from just before the live version stops until one is live again
#   before    the database and the `current` of before, exactly while a version is not checked. Matro answers nobody meanwhile
#             (packages/core/server/http.js), so going back loses nothing that a user wrote. It comes and goes by a rename: half a copy must
#             never look like a whole one, and with it a deploy is done or undone as a whole.
#   now       made by hand: the next `activate` within ten minutes does not wait for viewers. It uses it up, also when it then fails; an older one
#             is only removed, so a forgotten one never lets a later deploy interrupt somebody
#   last      what `before` was at the last deploy
# Killed at any moment, the next run first takes back what it finds. Proof: scripts/verify-deploy.sh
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
commit_of() { sed -n 's/^DEPLOY_COMMIT=//p' "$1/.env" 2>/dev/null || :; }
# address, version, seconds. A version set up by hand has no commit, there any answer of Matro counts, but not one of the tunnel.
answers() {
  commit=$(commit_of "$2")
  if [ -n "$commit" ]; then want="{\"commit\":\"$commit\"}"; else want='{"\(commit\|error\)"'; fi
  end=$(($(date +%s) + $3))
  until curl -s -m 5 "$1/version.json" | grep -q "^$want"; do
    [ "$(date +%s)" -lt $end ] || return 1
    sleep 1
  done
}
restore() {
  [ -d deploy/before ] || return 0
  rm -f matro.db matro.db-wal matro.db-shm && cp -p deploy/before/matro.db* . || return
  if [ -s deploy/before/current ]; then cp deploy/before/current deploy/current.new && mv deploy/current.new deploy/current; else rm -f deploy/current; fi || return
  sync && rm -rf deploy/finished && mv -T deploy/before deploy/finished && rm -rf deploy/finished
}
# The CD program waits a minute on the words `Another deploy is running` and lets a newer commit go first. After 125 it would only repeat this one.
later() { echo "error: $1. Waiting as for: Another deploy is running" >&2; }
unreachable() { later 'Matro is live here, but its public address does not answer'; }
# Asks the live Matro itself (packages/core/server/deploy-socket.js). No answer means go on: a version from before this question, or one that is
# down or hangs and waits for its repair.
wait_for_viewers() {
  [ -n "$now" ] || [ "$(curl -s -m 5 --unix-socket deploy/in-use.sock http://matro/ || :)" != 'in use' ] || { later 'somebody is watching, or media is being prepared or copied'; exit 1; }
}
cut_off() { [ -e deploy/started ] || [ -d deploy/before ]; }
back() {
  # 125: nobody knows what is live, so the CD program runs this again.
  touch deploy/started && stop && restore || { echo 'could not undo it' >&2; exit 125; }
  old=$(cat deploy/current 2>/dev/null || :)
  if [ -n "$old" ] && up "$old" && answers "$DEPLOY_URL" "$old" 60; then
    rm -f deploy/started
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
    if ! cut_off; then
      echo "${taken_back:-nothing was changed}" >&2
    # Not reachable from outside with the version before either: then it was the internet and not this commit.
    elif back && ! answers "$outside" "$old" 60; then
      unreachable
    fi
  fi
  exit "$code"
}
trap 'exit 143' HUP INT TERM # stopped from outside, the commit is not to blame
if [ "$1" = undo ]; then
  back
  exit
fi

# Nothing below may touch anything before the first `stop`.
# An empty folder would become a new Matro without accounts.
[ -f matro.db ] || [ -d deploy/before ] || { echo "error: there is no matro.db in $DEPLOY_DIR" >&2; exit 1; }
# Not Matro's own containers, and not the one this runs in: the CD program labels it with the project. Two of those cannot meet, see the lock.
users=$(docker ps --filter "volume=$DEPLOY_DIR" --format '{{.Label "com.docker.compose.project"}}|{{.Label "cd.project"}} {{.Names}}')
if echo "$users" | grep . | grep -v -e "^$project|" -e "^|$project "; then
  echo 'error: this container uses the data too, stop it first' >&2
  exit 1
fi
if ! cut_off && [ ! -f "${old:-/nowhere}/compose.yml" ] && [ -n "$(docker compose -p "$project" ps -aq)" ]; then
  echo "error: there would be no way back. Matro runs here, but $DEPLOY_DIR/deploy/current does not name a folder with its compose.yml." >&2
  echo 'Make one, see "The first deploy" in apps/server/README.md' >&2
  exit 1
fi
[ -n "$(commit_of "$new")" ] || { echo "error: there is no DEPLOY_COMMIT in $new/.env" >&2; exit 1; }
outside=$(sed -n 's/^MATRO_PUBLIC_URL=//p' "$new/secrets.env")
outside=${outside%/}
mkdir -p deploy
trap undo EXIT
if cut_off; then
  echo 'the last run was cut off, taking it back first' >&2
  if back; then taken_back='the run that was cut off was taken back, nothing else was changed'; fi # if not, this version is the repair
fi
now=$(find deploy/now -mmin -10 2>/dev/null || :)
rm -f deploy/now
[ -z "$now" ] || echo 'deploy/now is there: not waiting for viewers' >&2
wait_for_viewers # at once, so that a film does not get the tests below next to it every minute
app "$new" config --quiet
app "$new" pull --quiet --policy missing cloudflared
app "$new" run --rm --no-deps -T cloudflared tunnel ingress validate || { echo "error: the tunnel's config does not work" >&2; exit 1; }
# The new image with the real mounts and devices. Without this Matro would encode in software and nobody would notice.
app "$new" run --rm --no-deps -T matro sh -c '[ "$MATRO_VIDEO_ENCODER" != h264_nvenc ] ||
  "$MATRO_FFMPEG" -v error -f lavfi -i color=size=640x360:rate=24 -frames:v 1 -c:v h264_nvenc -f null -' || { echo 'error: the new image cannot start or cannot encode with NVENC' >&2; exit 1; }
# Matro runs, but outside nobody gets to it: that is not up to this version. When Matro itself is down, this is its repair.
if [ -n "$old" ] && ! answers "$outside" "$old" 15 && answers "$DEPLOY_URL" "$old" 5; then
  unreachable
  exit 1
fi

wait_for_viewers # again, the tests took a while
touch deploy/started
stop
rm -rf deploy/copy
mkdir deploy/copy
for file in matro.db matro.db-wal deploy/current; do [ ! -e "$file" ] || cp -p "$file" deploy/copy/; done
sync
mv -T deploy/copy deploy/before
up "$new"
answers "$DEPLOY_URL" "$new" 60 || { echo "error: Matro does not answer with $(commit_of "$new")" >&2; app "$new" logs --tail 20 matro >&2; exit 1; }
answers "$outside" "$new" 60 || { echo "error: the public address does not answer with $(commit_of "$new")" >&2; app "$new" logs --tail 20 cloudflared >&2; exit 1; }
trap '' HUP INT TERM # as good as live
echo "$new" > deploy/current.new
mv deploy/current.new deploy/current
rm -rf deploy/last
rm -f deploy/started
sync
mv -T deploy/before deploy/last # only this makes it so: up to here it is all undone together
sync
