#!/bin/bash
# Runs the real scripts/deploy.sh against a real Docker, without a GPU and with throwaway data: good and bad versions, kills at random moments.
# Each run gets a container of its own, made as cd-deployer makes it (start() and swap() in its deployer.py): keep the two alike.
# Needs only Docker. From the repository root:  bash scripts/verify-deploy.sh [number of kills]
set -eu
NAME=matro-proof DIR=/srv/matro-proof PORT=18484 OUTSIDE=18485
if [ -z "${INSIDE:-}" ]; then
  export MSYS_NO_PATHCONV=1
  docker build -q -t $NAME:good . > /dev/null
  docker build -q -t $NAME:tools - > /dev/null <<'TOOLS'
# The base of its image, and what it adds for deploys. The rest there is for builds.
FROM ghcr.io/actions/actions-runner:latest
COPY --from=docker/compose-bin:v2.40.3 /docker-compose /usr/libexec/docker/cli-plugins/docker-compose
USER 1000:1000
TOOLS
  docker network create $NAME > /dev/null
  docker network inspect ollama > /dev/null 2>&1 || { docker network create ollama > /dev/null; made=ollama; }
  cleanup() {
    docker ps -aq --filter label=cd.project=$NAME | xargs -r docker rm -f > /dev/null
    docker ps -aq --filter label=com.docker.compose.project=$NAME | xargs -r docker rm -f > /dev/null
    docker run --rm -u 0 -v /srv:/srv $NAME:tools rm -rf $DIR
    docker rm -f $NAME-foreign $NAME-lock > /dev/null 2>&1 || :
    docker network rm $NAME ${made:-} > /dev/null
    docker images -q $NAME | sort -u | xargs -r docker rmi -f > /dev/null
  }
  trap cleanup EXIT
  tar -c compose.yml scripts/deploy.sh scripts/verify-deploy.sh | docker run --rm -i --init -u 0 --network host -e INSIDE=1 \
    -v /var/run/docker.sock:/var/run/docker.sock -v $DIR:$DIR $NAME:tools sh -c "mkdir /code && tar -x --no-same-owner -C /code && cd /code && bash scripts/verify-deploy.sh ${1:-12}"
  exit
fi

export COMPOSE_PROJECT_NAME=$NAME DEPLOY_DIR=$DIR/data DEPLOY_URL=http://127.0.0.1:$PORT
GOOD=$(printf 'a%.0s' {1..40}) NEXT=$(printf 'b%.0s' {1..40}) BAD=$(printf 'c%.0s' {1..40}) V2=$(printf 'd%.0s' {1..40})
mkdir -p $DIR/{data,media,movies,shows,releases,tunnel}
echo 'service: http://matro:8484' > $DIR/tunnel/config.yml
echo '{}' > $DIR/fcm.json
chown -R 1000:1000 $DIR

# Stands in for the tunnel: the routes come from the mounted folder, and without Matro it answers with a page of its own, as Cloudflare does.
{ echo "FROM $NAME:good"; cat <<'X'; } | docker build -q -t $NAME:tunnel - > /dev/null
USER root
RUN printf '%s\n' '#!/usr/local/bin/node' \
  'const http = require("http"), route = () => /^service: http:..(.*):(.*)$/m.exec(require("fs").readFileSync("/etc/cloudflared/config.yml", "utf8"));' \
  'if (process.argv.includes("validate")) process.exit(route() ? 0 : 1);' \
  'http.createServer((q, r) => { let f; const no = () => r.headersSent || r.writeHead(502).end("<html>error 1033");' \
  '  try { f = route(); } catch {} if (!f) return no();' \
  '  http.get({ host: f[1], port: f[2], path: q.url }, a => { r.writeHead(a.statusCode); a.pipe(r); }).on("error", no); }).listen(80);' \
  > /usr/local/bin/cloudflared && chmod +x /usr/local/bin/cloudflared
USER node
ENTRYPOINT ["cloudflared"]
X

SCHEMA=$(docker run --rm $NAME:good node -p "require('./packages/core/server/db').SCHEMA_VERSION")
# An image that says $2, and with $3 one with a newer schema that changes every row at its start.
image() {
  local more=
  [ -z "${3:-}" ] || more="USER root
RUN sed -i 's/^const SCHEMA_VERSION = $SCHEMA;/const SCHEMA_VERSION = $((SCHEMA + 1));/; s/PRAGMA user_version = .{SCHEMA_VERSION};/& UPDATE users SET created = 99;/' packages/core/server/db.js && grep -q 'SCHEMA_VERSION = $((SCHEMA + 1));' packages/core/server/db.js && grep -q created.=.99 packages/core/server/db.js
USER node"
  printf 'FROM %s:good\n%s\nENV DEPLOY_COMMIT=%s\n' $NAME "$more" "$2" | docker build -q -t $NAME:"$1" - > /dev/null
}
release() { # name, image, commit, more for its tunnel
  mkdir -p $DIR/releases/"$1"/scripts
  cp compose.yml $DIR/releases/"$1"/ && cp scripts/deploy.sh $DIR/releases/"$1"/scripts/
  printf 'DEPLOY_IMAGE=%s\nDEPLOY_COMMIT=%s\n' "$NAME:$2" "$3" > $DIR/releases/"$1"/.env
  printf '%s\n' MATRO_LISTEN=127.0.0.1:$PORT MATRO_NETWORK=$NAME MATRO_TRUST_PROXY_FROM=10.0.0.0/8 MATRO_MEDIA_DIR=$DIR/media MATRO_MOVIES_DIR=$DIR/movies \
    MATRO_SHOWS_DIR=$DIR/shows MATRO_FCM_FILE=$DIR/fcm.json MATRO_TUNNEL_DIR=$DIR/tunnel MATRO_PUBLIC_URL=http://127.0.0.1:$OUTSIDE/ MATRO_VIDEO_ENCODER=software 'MATRO_MNEMO_ANON_KEY=a$b"c #d' > $DIR/releases/"$1"/secrets.env
  cat > $DIR/releases/"$1"/compose.override.yml <<X
services:
  matro: {devices: !reset []}
  cloudflared: {image: "$NAME:tunnel", pull_policy: never, init: true, ports: ["127.0.0.1:$OUTSIDE:80"], sysctls: {net.ipv4.ip_unprivileged_port_start: 0}${4:-}}
X
  chmod 600 $DIR/releases/"$1"/secrets.env
  chown -R 1000:1000 $DIR/releases/"$1"
}
SOCKET=/var/run/docker.sock RUN=cd-$NAME-activate-1
start() { # version, command, more for docker
  docker run -d --init --name $RUN --label cd.project=$NAME --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges --log-opt max-size=20m \
    -e HOME=/tmp -e DEPLOY_DIR -e DEPLOY_URL -e COMPOSE_PROJECT_NAME --network host --cpus 2 --memory 1g --pids-limit 512 --read-only --tmpfs /tmp \
    --mount type=bind,src=$SOCKET,dst=$SOCKET --group-add "$(stat -c %g $SOCKET)" --mount type=bind,src=$DIR/releases,dst=$DIR/releases,readonly \
    --mount "type=bind,src=$DEPLOY_DIR,dst=$DEPLOY_DIR" -w $DIR/releases/"$1" ${3:-} $NAME:tools sh scripts/deploy.sh "${2:-activate}" > /dev/null
}
ended() { # its exit code
  local code
  code=$(docker wait $RUN)
  docker logs $RUN > $DIR/log 2>&1
  docker rm $RUN > /dev/null
  return "$code"
}
deploy() { start "$@" && ended; }
served() { curl -s -m 3 $DEPLOY_URL/version.json | grep -o '[0-9a-f]\{40\}'; }
status() { curl -s -m 3 -o /dev/null -w '%{http_code}' $DEPLOY_URL/api/status || :; }
of() { docker ps -aq --no-trunc --filter label=com.docker.compose.project=$NAME --filter label=com.docker.compose.service="$1"; }
sql() { docker run --rm -i -v $DIR/data:/data $NAME:good node -e "const d=new (require('node:sqlite').DatabaseSync)('/data/matro.db');d.exec('PRAGMA busy_timeout=5000');console.log(JSON.stringify(d.prepare(process.argv[1]).all().map(Object.values)))" "$1"; }
users=0
write() { users=$((users + 1)); sql "INSERT INTO users (username,hash,role,created) VALUES ('user$users','h','viewer',0) RETURNING id" > /dev/null; }
running() { docker ps -q --no-trunc --filter label=com.docker.compose.project=$NAME | sort; }
outside() { curl -s -m 3 http://127.0.0.1:$OUTSIDE/version.json; }
# What cd-deployer needs to wait: no exit code of an interruption, and the words in the last 50 lines.
waits() { [ $code = 1 ] && tail -50 $DIR/log | grep -q 'public address does not answer.*Another deploy is running'; }
# A player reports, as the web and the phone do. The session of user1 is made below.
token=$(printf 't%.0s' {1..43})
player() { # path, more JSON
  [ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' -H 'x-matro: 1' -H "authorization: Bearer $token" -d "{\"session\":\"tv\"${2:-}}" "$DEPLOY_URL/api/playback/$1")" = 200 ] || fail "the player cannot report $1"
}
fail() { echo "FAIL $*"; cat $DIR/log; exit 1; }
# The version is live and open, its schema fits, every row is there, and the tunnel is the same container as at the beginning.
expect() { # what, commit, schema: 1 for the one of today, 2 for the newer one
  [ "$(served)" = "$2" ] || fail "$1: serves $(served)"
  [ "$(status)" = 200 ] || fail "$1: status $(status)"
  [ "$(sql "SELECT (SELECT user_version FROM pragma_user_version), (SELECT COUNT(*) FROM users), (SELECT COUNT(*) > 0 FROM users WHERE created = 99), (SELECT integrity_check FROM pragma_integrity_check)")" = "[[$((SCHEMA + $3 - 1)),$users,$(($3 - 1)),\"ok\"]]" ] || fail "$1: database $(sql 'SELECT COUNT(*) FROM users')"
  [ ! -e $DIR/data/deploy/before ] && [ ! -e $DIR/data/deploy/started ] || fail "$1: still marked as unfinished"
  [ "$(outside)" = "{\"commit\":\"$2\"}" ] || fail "$1: outside $(outside)"
  [ "$(sed -n 's/^DEPLOY_COMMIT=//p' "$(cat $DIR/data/deploy/current)/.env")" = "$2" ] || fail "$1: current is $(cat $DIR/data/deploy/current)"
  [ -z "${tunnel:-}" ] || [ "$(of cloudflared)" = "$tunnel" ] || fail "$1: the tunnel was replaced"
  echo "ok   $1"
}

image good-a $GOOD; image next $NEXT; image bad $GOOD broken; image v2 $V2 newer
# From before deploys could ask who is watching.
printf 'FROM %s:good\nUSER root\nRUN sed -i "s/answerDeploys(config.dataDir, app.inUse)/null/" packages/core/server/index.js && ! grep -q "answerDeploys(" packages/core/server/index.js\nUSER node\n' $NAME | docker build -q -t $NAME:old - > /dev/null
release good good-a $GOOD; release next next $NEXT; release bad bad $BAD; release v2 v2 $V2

deploy good && fail 'an empty folder became a new Matro'
grep -q 'no matro.db' $DIR/log || fail 'wrong message'
echo 'ok   an empty data folder is refused'

# As the hand-made setup is today: same project, a version that knows nothing of deploys, a tunnel with another name.
mkdir -p $DIR/data/deploy/by-hand
cat > $DIR/data/deploy/by-hand/compose.yml <<X
name: $NAME
services:
  matro: {image: "$NAME:old", restart: always, ports: ["127.0.0.1:$PORT:8484"], environment: {MATRO_VIDEO_ENCODER: software, DEPLOY_COMMIT: ""}, volumes: ["$DIR/data:/data", "$DIR/media:/media"]}
  tunnel: {image: "$NAME:tunnel", init: true, ports: ["127.0.0.1:$OUTSIDE:80"], volumes: ["$DIR/tunnel:/etc/cloudflared:ro"]}
networks: {default: {name: $NAME, external: true}}
X
chown -R 1000:1000 $DIR/data
docker compose -f $DIR/data/deploy/by-hand/compose.yml up -d 2> /dev/null
for _ in {1..40}; do [ "$(status)" != 200 ] || break; sleep 1; done
write
before=$(running)
for label in some=thing cd.project=another; do
  docker run -d --name $NAME-foreign --init --label $label -v $DIR/data:/data $NAME:good sleep 600 > /dev/null
  deploy good && fail 'went live while another container uses the data'
  docker rm -f $NAME-foreign > /dev/null
  grep -q "$NAME-foreign" $DIR/log && grep -q 'uses the data too' $DIR/log && [ "$(running)" = "$before" ] || fail "a foreign container with $label"
done
echo 'ok   a foreign container on the data is refused, also one of another project of the CD program'
deploy good && fail 'went on without a way back'
grep -q 'no way back' $DIR/log && [ "$(running)" = "$before" ] && [ "$(status)" = 200 ] || fail 'the first deploy without current'
echo 'ok   the first deploy without deploy/current is refused, the old containers run on'
echo $DIR/data/deploy/by-hand > $DIR/data/deploy/current
mv $DIR/shows $DIR/away
deploy good && fail 'went live without a library'
grep -q 'nothing was changed' $DIR/log && [ "$(running)" = "$before" ] || fail 'a failed check touched the hand-made version'
mv $DIR/away $DIR/shows
echo 'ok   a failed check leaves the hand-made version running'
deploy bad && fail 'a bad first version went live'
[ "$(status)" = 200 ] && [ -z "$(served)" ] && [ "$(outside)" = '{"commit":null}' ] && [ "$(sql 'SELECT COUNT(*) FROM users')" = '[[1]]' ] &&
  [ "$(cat $DIR/data/deploy/current)" = $DIR/data/deploy/by-hand ] || fail 'the hand-made version is not back'
grep -q 'is live again' $DIR/log || fail 'the hand-made version is back, but the script does not know'
echo 'ok   a bad first version: the hand-made one is back, also outside'

sql "INSERT INTO sessions (token_hash,user_id,created,expires) VALUES ('$(printf %s "$token" | sha256sum | cut -d' ' -f1)',1,0,9e15) RETURNING 1" > /dev/null
player state ',"playing":true'
deploy good || fail 'first deploy, while somebody watches a version that cannot tell'
expect 'the first deploy is live' $GOOD 1
[ -z "$(of tunnel)" ] || fail 'the old tunnel still runs'
tunnel=$(of cloudflared)
[ "$(docker exec "$(of matro)" node -p 'process.env.MATRO_MNEMO_ANON_KEY + process.getuid()')" = 'a$b"c #d1000' ] || fail 'values in the app'
echo 'ok   values arrive as they are'
write
deploy next || fail 'second deploy'
expect 'the next version is live' $NEXT 1

# Somebody watches: refused before anything stops, and the words make the CD program try again.
app=$(running)
player state ',"playing":true'
code=0; deploy good || code=$?
[ $code = 1 ] && tail -50 $DIR/log | grep -q 'somebody is watching.*Another deploy is running' && grep -q 'nothing was changed' $DIR/log || fail "somebody watches: exit $code"
[ "$(running)" = "$app" ] || fail 'somebody watches: containers were replaced'
for address in $DEPLOY_URL http://127.0.0.1:$OUTSIDE; do
  ! curl -s -m 5 "$address/version.json" "$address/api/status" "$address/deploy/in-use.sock" | grep -qi 'in use' || fail "$address tells that somebody watches"
done
expect 'somebody watches: nothing touched, the CD program waits' $NEXT 1
# They start during the tests of the new version, here a slow one of the tunnel's.
release lost good-a $GOOD ', entrypoint: [sh, -c, "sleep 6"]'
player stop
start lost
sleep 3; player state ',"playing":true'
code=0; ended || code=$?
[ $code = 1 ] && grep -q 'somebody is watching.*Another deploy is running' $DIR/log && [ "$(running)" = "$app" ] || fail "somebody starts during the tests: exit $code"
expect 'somebody starts watching during the tests: nothing touched either' $NEXT 1
mark() { touch -d "$1" $DIR/data/deploy/now; chown 1000:1000 $DIR/data/deploy/now; }
mark '11 minutes ago'
code=0; deploy good || code=$?
[ $code = 1 ] && grep -q 'somebody is watching.*Another deploy is running' $DIR/log && [ ! -e $DIR/data/deploy/now ] || fail "a forgotten deploy/now: exit $code"
expect 'a forgotten deploy/now: removed, and it still waits' $NEXT 1
mark now
deploy good || fail 'deploy/now does not skip the wait'
[ ! -e $DIR/data/deploy/now ] || fail 'deploy/now was not used up'
expect 'deploy/now: goes through while somebody watches' $GOOD 1
player state ',"playing":true'
code=0; deploy next || code=$?
[ $code = 1 ] && grep -q 'somebody is watching' $DIR/log || fail "deploy/now counted twice: exit $code"
expect 'deploy/now counts once: the next one waits again' $GOOD 1
mark now; deploy next || fail 'deploy/now for the way back'
player stop
deploy good || fail 'nobody watches any more'
expect 'nobody watches any more: it goes through' $GOOD 1
player state ',"playing":true'
docker pause "$(of matro)" > /dev/null
deploy next || fail 'a Matro that hangs blocks its repair'
expect 'a Matro that hangs while somebody watches does not block its repair' $NEXT 1
player state ',"playing":true'
docker kill "$(of matro)" > /dev/null
[ -S $DIR/data/deploy/in-use.sock ] || fail 'the killed Matro left no socket, so this proves nothing'
deploy good || fail 'a Matro that is down blocks its repair'
expect 'a Matro that is down does not block its repair' $GOOD 1
player state ',"playing":true'
touch $DIR/data/deploy/started; chown 1000:1000 $DIR/data/deploy/started
deploy next undo || fail 'undo waits for viewers'
grep -q 'is live again' $DIR/log || fail 'undo waits for viewers'
expect 'undo does not wait for viewers' $GOOD 1
deploy next || fail 'back to the next version'

write
(while sleep 0.05; do echo "$(served) $(status)"; done) > $DIR/seen 2> /dev/null & watcher=$!
deploy bad && fail 'a version with the wrong commit went live'
kill $watcher
expect 'a version that fails its check is undone' $NEXT 1
grep -q "^$GOOD 503" $DIR/seen && ! grep -q "^$GOOD 200" $DIR/seen || fail 'users got into an unchecked version, or it never ran'
echo 'ok   nobody got into it'

# The new version answers here, but its tunnel leads nowhere.
release lost good-a $GOOD ', command: !override [tunnel, run], volumes: !override ["$DIR/media:/etc/cloudflared:ro"]'
sed -i "s#\$DIR#$DIR#" $DIR/releases/lost/compose.override.yml
code=0; deploy lost || code=$?
grep -q "tunnel's config does not work" $DIR/log && grep -q 'nothing was changed' $DIR/log || fail 'a tunnel without routes'
[ "$(of cloudflared)" = "$tunnel" ] || fail 'a tunnel without routes was started'
expect 'a tunnel without routes changes nothing' $NEXT 1
touch $DIR/data/deploy/started; chown 1000:1000 $DIR/data/deploy/started
deploy lost && fail 'a tunnel without routes went live'
grep -q 'cut off was taken back, nothing else was changed' $DIR/log && ! grep -q '^nothing was changed' $DIR/log || fail 'a cut-off run was taken back, but it says that nothing was changed'
expect 'a failed check after a cut-off run: says that it was taken back' $NEXT 1
release lost good-a $GOOD ', networks: !override {elsewhere: }'
printf 'networks: {elsewhere: {name: ollama, external: true}}\n' >> $DIR/releases/lost/compose.override.yml
sed -i 's/  matro: {devices: !reset \[\]}/  matro: {devices: !reset [], networks: !override {default: }}/' $DIR/releases/lost/compose.override.yml
code=0; deploy lost || code=$?
[ $code = 1 ] && grep -q 'public address does not answer with' $DIR/log && ! waits || fail "outside broken by the new version: exit $code"
tunnel=$(of cloudflared) # it was another one for a moment
expect 'outside address broken by the new version: undone' $NEXT 1

app=$(running)
mv $DIR/tunnel/config.yml $DIR/tunnel/away; echo 'service: http://nowhere:1' > $DIR/tunnel/config.yml
code=0; deploy good || code=$?
waits && [ "$(running)" = "$app" ] && [ "$(served)" = $NEXT ] && [ ! -e $DIR/data/deploy/started ] || fail "outside broken before: exit $code"
mv $DIR/tunnel/away $DIR/tunnel/config.yml
expect 'outside address broken before: nothing touched, the CD program waits' $NEXT 1

(until [ -d $DIR/data/deploy/before ]; do sleep 0.1; done; sed -i 's/matro/nowhere/' $DIR/tunnel/config.yml) &
code=0; deploy good || code=$?
waits || fail "an outage during the deploy: exit $code"
sed -i 's/nowhere/matro/' $DIR/tunnel/config.yml
expect 'an outage during the deploy: undone, the CD program waits' $NEXT 1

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

docker run -d --rm --name $NAME-lock --label cd.project=$NAME -v $DIR/data:$DIR/data -w $DIR/data $NAME:tools sh -c 'exec 9< .; flock 9; sleep 600' > /dev/null
sleep 1
deploy bad && fail 'two at once'
grep -q 'Another deploy is running' $DIR/log || fail 'two at once: wrong message'
docker rm -f $NAME-lock > /dev/null
expect 'two at once: the second one waits' $NEXT 1

# As the CD program does when the time is up.
start bad
until [ -d $DIR/data/deploy/before ]; do sleep 0.1; done
docker stop -t 60 $RUN > /dev/null
code=0; ended || code=$?
[ $code = 143 ] || fail "stopped from outside: exit $code"
expect 'stopped from outside, a minute to undo: undone' $NEXT 1

# Killed between writing `current` and moving `before`: PATH leads to an `mv` that kills there.
mkdir $DIR/releases/bin
cat > $DIR/releases/bin/mv <<'X'
#!/bin/sh
/bin/mv "$@" || exit
[ "$2" != deploy/current ] || kill -9 $PPID
X
chmod +x $DIR/releases/bin/mv
for again in undo activate; do
  write
  deploy v2 activate "-e PATH=$DIR/releases/bin:/usr/local/bin:/usr/bin:/bin" && fail 'was not killed at the end'
  [ "$(cat $DIR/data/deploy/current)" = $DIR/releases/v2 ] && [ -d $DIR/data/deploy/before ] || fail 'was not killed at that place'
  [ "$(status)" = 503 ] || fail 'users got in before the end'
  if [ $again = undo ]; then deploy next undo || fail 'undo at the end'; else deploy bad && fail 'a bad version went live'; fi
  expect "killed between current and before, $again: undone together" $NEXT 1
done

for n in $(seq "$1"); do
  write
  start bad
  after=$((RANDOM % 14)).$((RANDOM % 10))
  sleep $after
  marker=$([ -d $DIR/data/deploy/before ] && echo unchecked || echo 'not started')
  docker kill $RUN > /dev/null 2>&1 || :
  ended || :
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
