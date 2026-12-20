#!/usr/bin/env bash
set -euo pipefail
# Only transient local resources, never use an owner's volume, DNS or secrets.
tag="prism-test-$(openssl rand -hex 8)"
net="$tag-net"
cleanup() {
  if [[ $? -ne 0 ]]; then docker logs "$tag" 2>&1 | tail -25 || true; docker logs "$tag-proxy" 2>&1 | tail -5 || true; fi
  docker rm -f "$tag" "$tag-proxy" >/dev/null 2>&1 || true
  docker network rm "$net" >/dev/null 2>&1 || true
  docker volume rm "$tag-data" >/dev/null 2>&1 || true
  docker image rm "$tag" >/dev/null 2>&1 || true
}
options=()
if [[ -n "${PRISM_BUILD_CA:-}" ]]; then
  options+=(--secret "id=build-ca,src=$PRISM_BUILD_CA")
fi
docker build "${options[@]}" -t "$tag" .
docker network create --internal "$net" >/dev/null
trap cleanup EXIT
docker volume create "$tag-data" >/dev/null
export PRISM_VAULT_KEY
PRISM_VAULT_KEY=$(openssl rand -hex 32)
start() {
  docker run -d --network "$net" --network-alias prism --name "$tag" \
    -e PRISM_ORIGIN=https://prism.invalid -e PRISM_VAULT_KEY \
    -v "$tag-data:/data" "$tag" >/dev/null
}
start
docker run -d --name "$tag-proxy" --network "$net" -e PRISM_DOMAIN=:80 -e NO_PROXY=prism -e no_proxy=prism \
  -v "$PWD/deploy/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 >/dev/null
check() {
 docker exec "$tag" node --input-type=module -e '
 const base="http://"+process.argv[1];
 const get=path=>fetch(base+path,{redirect:"error",signal:AbortSignal.timeout(3000)});
 for(let i=0;i<20;i++){
   if(await get("/readyz").then(r=>r.ok).catch(()=>false))break;
   await new Promise(resolve=>setTimeout(resolve,500));
 }
 if(!(await get("/readyz")).ok || !(await (await get("/api/config")).json()).hosted ||
 (await get("/api/state")).status!==401 || !(await get("/")).headers.get("content-security-policy")?.includes("frame-ancestors"))throw Error("Proxy smoke failed")
 ' "$tag-proxy"
}
check
docker stop -t 12 "$tag" >/dev/null
test "$(docker inspect --format '{{.State.ExitCode}}' "$tag")" = 0
docker rm "$tag" >/dev/null
start
check
