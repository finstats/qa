#!/usr/bin/env bash
# Builds the image of this working tree, as `docker build` does. Usage: qa/local-image.sh [tag] [docker build options…]   (finstats:local)
#
# While .cargo/config.toml patches FinUI and FinMotion to the checkouts beside this one (their commits are not pushed yet),
# `docker build` alone cannot see them: they are handed over as build contexts of their own, and the Dockerfile is read
# with three lines added that put them where that file says they are. Nothing of it is in the Dockerfile that is committed.
#
# `--no-cache-filter image` makes the last stage anew, with the Alpine packages of today: out of Docker's cache it keeps
# those of the day it was first made.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; TAG="${1:-finstats:local}"; shift || true
cd "$ROOT"
[ -f .cargo/config.toml ] || exec docker build -t "$TAG" "$@" .

beside='COPY .cargo ./.cargo\nCOPY --from=finui --exclude=node_modules --exclude=qa . /finui\nCOPY --from=finmotion --exclude=node_modules --exclude=qa . /finmotion'
# Docker keeps cargo's target folder between builds under one name, and FinUI is /finui in it whichever checkout it came from:
# two checkouts built by turns would each be given what was compiled of the other's. So each has a folder of its own.
own="$(printf %s "$ROOT" | sha256sum | cut -c1-8)"
dockerfile="$(sed "s|^WORKDIR /src\$|&\n$beside|; s|id=finstats-target|&-$own|" Dockerfile)"
grep -q -- '--from=finui' <<< "$dockerfile" || { echo "The Dockerfile has no 'WORKDIR /src' line to put FinUI and FinMotion after." >&2; exit 1; }
docker build -t "$TAG" "$@" --build-context finui=../finui --build-context finmotion=../finmotion -f - . <<< "$dockerfile"
