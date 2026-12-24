#!/bin/bash
# Runs the real scripts/deploy.sh against a real Docker, without a GPU and with throwaway data: good and bad versions, kills at random moments.
# Needs only Docker. From the repository root:  bash scripts/verify-deploy.sh [number of kills]
set -eu
NAME=matro-proof DIR=/srv/matro-proof PORT=18484
if [ -z "${INSIDE:-}" ]; then
  export MSYS_NO_PATHCONV=1
  docker build -q -t $NAME:good . > /dev/null
  docker build -q -t $NAME:tools - > /dev/null <<'TOOLS'
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates procps
COPY --from=docker:29-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker/compose-bin:v2.40.3 /docker-compose /usr/libexec/docker/cli-plugins/docker-compose
TOOLS
  docker network create $NAME > /dev/null
  docker network inspect ollama > /dev/null 2>&1 || { docker network create ollama > /dev/null; made=ollama; }
  cleanup() {
    docker ps -aq --filter label=com.docker.compose.project=$NAME | xargs -r docker rm -f > /dev/null
    docker run --rm -v /srv:/srv $NAME:tools rm -rf $DIR
    docker network rm $NAME ${made:-} > /dev/null
    docker images -q $NAME | sort -u | xargs -r docker rmi -f > /dev/null
  }
  trap cleanup EXIT
  tar -c compose.yml scripts/deploy.sh scripts/verify-deploy.sh | docker run --rm -i --init --network host -e INSIDE=1 \
    -v /var/run/docker.sock:/var/run/docker.sock -v $DIR:$DIR $NAME:tools sh -c "mkdir /code && tar -x -C /code && cd /code && bash scripts/verify-deploy.sh ${1:-12}"
  exit
fi

export COMPOSE_PROJECT_NAME=$NAME DEPLOY_DIR=$DIR/data DEPLOY_URL=http://127.0.0.1:$PORT
GOOD=$(printf 'a%.0s' {1..40}) NEXT=$(printf 'b%.0s' {1..40}) BAD=$(printf 'c%.0s' {1..40}) V2=$(printf 'd%.0s' {1..40})
mkdir -p $DIR/{data,media,movies,shows,releases}
echo '{}' > $DIR/fcm.json
chown -R 1000:1000 $DIR

# An image that says $2, and with $3 one with a newer schema that changes every row at its start.
image() {
  local more=
  [ -z "${3:-}" ] || more="USER root
RUN sed -i 's/^const SCHEMA_VERSION = 1;/const SCHEMA_VERSION = 2;/; s/PRAGMA user_version = .{SCHEMA_VERSION};/PRAGMA user_version = 2; UPDATE users SET created = 99;/' packages/core/server/db.js && grep -q created.=.99 packages/core/server/db.js
USER node"
  printf 'FROM %s:good\n%s\nENV DEPLOY_COMMIT=%s\n' $NAME "$more" "$2" | docker build -q -t $NAME:"$1" - > /dev/null
}
release() { # name, image, commit
  mkdir -p $DIR/releases/"$1"/scripts
  cp compose.yml $DIR/releases/"$1"/ && cp scripts/deploy.sh $DIR/releases/"$1"/scripts/
  printf 'DEPLOY_IMAGE=%s\nDEPLOY_COMMIT=%s\n' "$NAME:$2" "$3" > $DIR/releases/"$1"/.env
  printf '%s\n' MATRO_LISTEN=127.0.0.1:$PORT MATRO_NETWORK=$NAME MATRO_TRUST_PROXY_FROM=10.0.0.0/8 MATRO_MEDIA_DIR=$DIR/media MATRO_MOVIES_DIR=$DIR/movies \
    MATRO_SHOWS_DIR=$DIR/shows MATRO_FCM_FILE=$DIR/fcm.json TUNNEL_TOKEN=token-of-the-tunnel MATRO_VIDEO_ENCODER=software 'MATRO_MNEMO_ANON_KEY=a$b"c #d' > $DIR/releases/"$1"/secrets.env
  cat > $DIR/releases/"$1"/compose.override.yml <<X
services:
  matro: {devices: !reset []}
  cloudflared: {image: "$NAME:good", pull_policy: never, init: true, command: !override [sleep, infinity]}
X
}
deploy() { (cd $DIR/releases/"$1" && exec sh scripts/deploy.sh "${2:-activate}") > $DIR/log 2>&1; }
served() { curl -s -m 3 $DEPLOY_URL/version.json | grep -o '[0-9a-f]\{40\}'; }
status() { curl -s -m 3 -o /dev/null -w '%{http_code}' $DEPLOY_URL/api/status || :; }
of() { docker ps -aq --no-trunc --filter label=com.docker.compose.project=$NAME --filter label=com.docker.compose.service="$1"; }
sql() { docker run --rm -i -v $DIR/data:/data $NAME:good node -e "const d=new (require('node:sqlite').DatabaseSync)('/data/matro.db');d.exec('PRAGMA busy_timeout=5000');console.log(JSON.stringify(d.prepare(process.argv[1]).all().map(Object.values)))" "$1"; }
users=0
write() { users=$((users + 1)); sql "INSERT INTO users (username,hash,role,created) VALUES ('user$users','h','viewer',0) RETURNING id" > /dev/null; }
fail() { echo "FAIL $*"; cat $DIR/log; exit 1; }
# The version is live and open, its schema fits, every row is there, and the tunnel is the same container as at the beginning.
expect() { # what, commit, schema
  [ "$(served)" = "$2" ] || fail "$1: serves $(served)"
  [ "$(status)" = 200 ] || fail "$1: status $(status)"
  [ "$(sql "SELECT (SELECT user_version FROM pragma_user_version), (SELECT COUNT(*) FROM users), (SELECT COUNT(*) > 0 FROM users WHERE created = 99), (SELECT integrity_check FROM pragma_integrity_check)")" = "[[$3,$users,$(($3 - 1)),\"ok\"]]" ] || fail "$1: database $(sql 'SELECT COUNT(*) FROM users')"
  [ ! -d $DIR/data/deploy/before ] || fail "$1: still marked as unchecked"
  [ -z "${tunnel:-}" ] || [ "$(of cloudflared)" = "$tunnel" ] || fail "$1: the tunnel was replaced"
  echo "ok   $1"
}

image next $NEXT; image bad $GOOD broken; image v2 $V2 newer
release good good-a $GOOD; release next next $NEXT; release bad bad $BAD; release v2 v2 $V2
image good-a $GOOD

deploy good && fail 'an empty folder became a new Matro'
grep -q 'no matro.db' $DIR/log || fail 'wrong message'
echo 'ok   an empty data folder is refused'

# As the hand-made setup is today: same project, a version that knows nothing of deploys, a tunnel with another name.
mkdir $DIR/data/deploy $DIR/data/deploy/by-hand
cat > $DIR/data/deploy/by-hand/compose.yml <<X
name: $NAME
services:
  matro: {image: "$NAME:next", restart: always, ports: ["127.0.0.1:$PORT:8484"], environment: {MATRO_VIDEO_ENCODER: software, DEPLOY_COMMIT: ""}, volumes: ["$DIR/data:/data", "$DIR/media:/media"]}
  tunnel: {image: "$NAME:good", init: true, command: [sleep, infinity]}
networks: {default: {name: $NAME, external: true}}
X
chown -R 1000:1000 $DIR/data
docker compose -f $DIR/data/deploy/by-hand/compose.yml up -d 2> /dev/null
for _ in {1..40}; do [ "$(status)" != 200 ] || break; sleep 1; done
write
echo $DIR/data/deploy/by-hand > $DIR/data/deploy/current
deploy bad && fail 'a bad first version went live'
[ "$(status)" = 200 ] && [ -z "$(served)" ] && [ "$(sql 'SELECT COUNT(*) FROM users')" = '[[1]]' ] || fail 'the hand-made version is not back'
echo 'ok   a bad first version: the hand-made one is back'

deploy good || fail 'first deploy'
expect 'the first deploy is live' $GOOD 1
[ -z "$(of tunnel)" ] || fail 'the old tunnel still runs'
tunnel=$(of cloudflared)
[ "$(docker exec "$(of matro)" node -p '[process.env.MATRO_MNEMO_ANON_KEY,process.env.TUNNEL_TOKEN,process.getuid()].join("|")')" = 'a$b"c #d||1000' ] || fail 'values in the app'
echo 'ok   values arrive as they are, the token of the tunnel does not'
write
deploy next || fail 'second deploy'
expect 'the next version is live' $NEXT 1

write
(while sleep 0.05; do echo "$(served) $(status)"; done) > $DIR/seen 2> /dev/null & watcher=$!
deploy bad && fail 'a version with the wrong commit went live'
kill $watcher
expect 'a version that fails its check is undone' $NEXT 1
grep -q "^$GOOD 503" $DIR/seen && ! grep -q "^$GOOD 200" $DIR/seen || fail 'users got into an unchecked version, or it never ran'
echo 'ok   nobody got into it'

app=$(of matro)
sed -i 's/^services:/services: [/' $DIR/releases/bad/compose.yml
deploy bad && fail 'a broken compose.yml went live'
[ "$(of matro)" = "$app" ] || fail 'a broken compose.yml touched the live version'
expect 'a broken compose.yml changes nothing' $NEXT 1
release bad bad $BAD

mv $DIR/shows $DIR/away
deploy bad && fail 'went live without a library'
[ "$(of matro)" = "$app" ] && [ ! -e $DIR/shows ] || fail 'a missing library touched the live version, or was made'
mv $DIR/away $DIR/shows
expect 'a missing library folder changes nothing' $NEXT 1

(cd $DIR/data && exec 9< . && flock 9 && sleep 3) & sleep 0.5
deploy bad && fail 'two at once'
grep -q 'Another deploy is running' $DIR/log || fail 'two at once: wrong message'
wait $!
expect 'two at once: the second one waits' $NEXT 1

(cd $DIR/releases/bad && exec setsid sh scripts/deploy.sh activate) > $DIR/log 2>&1 & pid=$!
until [ -d $DIR/data/deploy/before ]; do sleep 0.1; done
kill -TERM $pid
code=0; wait $pid || code=$?
[ $code = 143 ] || fail "stopped from outside: exit $code"
expect 'stopped from outside: undone' $NEXT 1

for n in $(seq "$1"); do
  write
  (cd $DIR/releases/bad && exec setsid sh scripts/deploy.sh activate) > $DIR/log 2>&1 & pid=$!
  after=$((RANDOM % 14)).$((RANDOM % 10))
  sleep $after
  marker=$([ -d $DIR/data/deploy/before ] && echo unchecked || echo 'not started')
  pkill -9 -s $pid || : # the session: docker puts its compose into a group of its own, and in the real thing all die with the container
  wait $pid 2> /dev/null || :
  if [ $((n % 2)) = 1 ]; then
    deploy next undo || fail "undo after a kill after $after s"
    expect "killed after $after s ($marker), undo" $NEXT 1
  else
    deploy bad && fail 'a bad version went live after a kill'
    expect "killed after $after s ($marker), run again: undone" $NEXT 1
  fi
done

write
deploy v2 || fail 'new schema'
expect 'a version with a new schema is live' $V2 2
write
deploy next && fail 'an older version went live on a newer database'
grep -q 'changed by a newer Matro' $DIR/log || fail 'older version: wrong message'
expect 'an older version is refused, the newer one is back' $V2 2
echo "all good, $1 kills"
