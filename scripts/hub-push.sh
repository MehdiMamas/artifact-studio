#!/bin/bash
# Saves every canvas of a hub to its own private GitHub repo (<owner>/<id>-canvas, topic studio-canvas):
# creates the repo if missing, pushes the canvas folder's history as main and its <id>/* tags.
# shortcut: mirrors a one-repo hub by `git subtree split`; replaced when the hub becomes a folder of canvas repos (#59).
# Usage: hub-push.sh [hub dir, default ~/studio-hub] [owner, default MehdiMamas]
set -euo pipefail
hub="${1:-$HOME/studio-hub}"
owner="${2:-MehdiMamas}"
cd "$hub"
for manifest in */artifact.json; do
  id="${manifest%/artifact.json}"
  # The hub has no commits for this folder (e.g. it is its own repository): there is nothing to split, and trying would stop the run.
  [ -n "$(git log -1 --format=%H -- "$id")" ] || continue
  repo="$owner/$id-canvas"
  url="https://github.com/$repo.git"
  # Skip a canvas whose folder and tags did not change since the last push (a full split takes ~20 s).
  state="$(git rev-parse --git-dir)/hub-push-$id"
  now="$(git log -1 --format=%H -- "$id") $(git tag -l "$id/*" | tr '\n' ' ')"
  [ -f "$state" ] && [ "$(cat "$state")" = "$now" ] && continue
  if ! gh repo view "$repo" --json name >/dev/null 2>&1; then
    gh repo create "$repo" --private --description "Artifact Studio canvas: $id" >/dev/null
    gh repo edit "$repo" --add-topic studio-canvas >/dev/null
    echo "created $repo"
  fi
  remote="$(git ls-remote "$url" 2>/dev/null || true)"
  head="$(git subtree split --prefix="$id" HEAD 2>/dev/null)"
  if ! grep -q "^$head	refs/heads/main$" <<<"$remote"; then
    # One rejected canvas (e.g. an amended commit) must not stop the push of every canvas after it.
    if ! git push -q "$url" "$head:refs/heads/main"; then echo "FAILED $repo main (left for a person to look at)" >&2; continue; fi
    echo "$repo main -> ${head:0:7}"
  fi
  git tag -l "$id/*" | while read -r tag; do
    grep -q "	refs/tags/$tag$" <<<"$remote" && continue
    t="$(git subtree split --prefix="$id" "$tag" 2>/dev/null)"
    git push -q "$url" "$t:refs/tags/$tag"
    echo "$repo tag $tag"
  done
  echo "$now" >"$state"
done
