#!/usr/bin/env bash
# Deploys the production stack (compose.prod.yml) with images tagged by git SHA.
#
#   deploy.sh deploy <sha>   pull → migrate → up --wait → version check; on failure, back to the previous tag
#   deploy.sh rollback       start the previous tag again (images only; the schema stays as it is)
#
# Env:
#   DEPLOY_DIR   directory with compose.prod.yml, .env and the tag state (default: this script's directory)
#   DRY_RUN=1    print the commands instead of running them; docker is never called
set -euo pipefail

DEPLOY_DIR="${DEPLOY_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}"
DRY_RUN="${DRY_RUN:-0}"
COMPOSE_FILE="$DEPLOY_DIR/compose.prod.yml"
IMAGE_PREFIX="${IMAGE_PREFIX:-ghcr.io/vasiliypolyakov/ai-chat}"
CURRENT_TAG_FILE="$DEPLOY_DIR/.current_tag"
PREVIOUS_TAG_FILE="$DEPLOY_DIR/.previous_tag"

log() { printf '[deploy] %s\n' "$*" >&2; }
die() {
  log "error: $*"
  exit 1
}

usage() {
  printf 'Usage: %s deploy <git-sha> | rollback\n' "$(basename "$0")" >&2
  exit 2
}

# Runs a command, or only prints it with DRY_RUN=1.
run() {
  if [[ "$DRY_RUN" == "1" ]]; then
    printf '%q ' "$@"
    printf '\n'
  else
    "$@"
  fi
}

# docker compose for the given image tag.
compose() {
  local tag="$1"
  shift
  run env "IMAGE_TAG=$tag" docker compose -f "$COMPOSE_FILE" "$@"
}

# The tag comes from outside (CI, a terminal): only a git SHA, never "latest" or shell syntax.
validate_tag() {
  [[ "${1:-}" =~ ^[0-9a-f]{7,40}$ ]] || die "tag must be a git SHA (7-40 hex chars), got: '${1:-}'"
}

read_tag() {
  local file="$1"
  [[ -s "$file" ]] || return 1
  tr -d '[:space:]' <"$file"
}

write_tag() {
  if [[ "$DRY_RUN" == "1" ]]; then
    printf 'echo %q > %q\n' "$2" "$1"
  else
    printf '%s\n' "$2" >"$1"
  fi
}

# api answers inside the container network with the expected version.
check_version() {
  local tag="$1" body
  [[ "$DRY_RUN" == "1" ]] && return 0
  body="$(compose "$tag" exec -T api wget -q -O - http://127.0.0.1:3000/api/health)" || return 1
  [[ "$body" == *"\"version\":\"$tag\""* ]]
}

start() {
  local tag="$1"
  compose "$tag" up -d --wait --remove-orphans api web && check_version "$tag"
}

# Removes app images except the running and the previous release (so rollback needs no download).
# Age-based pruning is not safe here: "until" counts from the build date, not from the last use.
prune_images() {
  local keep_current="$1" keep_previous="${2:-}" ref
  if [[ "$DRY_RUN" == "1" ]]; then
    printf '# remove %s-{api,web} images except tags: %s %s\n' "$IMAGE_PREFIX" "$keep_current" "$keep_previous"
    return 0
  fi
  while IFS= read -r ref; do
    case "${ref##*:}" in
      "$keep_current" | "$keep_previous") ;;
      *) docker image rm "$ref" >/dev/null || true ;;
    esac
  done < <(docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E "^${IMAGE_PREFIX}-(api|web):" || true)
  docker image prune -f >/dev/null || true
}

preflight() {
  [[ "$DRY_RUN" == "1" ]] && return 0
  [[ -f "$COMPOSE_FILE" ]] || die "missing $COMPOSE_FILE"
  [[ -f "$DEPLOY_DIR/.env" ]] || die "missing $DEPLOY_DIR/.env (POSTGRES_PASSWORD, DOMAIN)"
  # One deploy at a time on this server (CI and a manual run must not overlap).
  exec 9>"$DEPLOY_DIR/.deploy.lock"
  flock -n 9 || die "another deploy is running"
}

cmd_deploy() {
  local tag="$1" previous=""
  validate_tag "$tag"
  preflight
  previous="$(read_tag "$CURRENT_TAG_FILE" || true)"

  log "pulling images for $tag"
  # Nothing changes on the server if the images are not there.
  compose "$tag" pull --quiet || die "pull failed; production is unchanged"

  log "running migrations"
  compose "$tag" run --rm migrate || die "migrations failed; the old containers keep running"

  log "starting api and web"
  if ! start "$tag"; then
    if [[ -n "$previous" && "$previous" != "$tag" ]]; then
      log "new version is not healthy, starting $previous again"
      start "$previous" || log "previous version is not healthy either"
    fi
    die "deploy of $tag failed"
  fi

  # State changes only after a successful start: a failed deploy leaves both tag files as they were,
  # so "rollback" still points to the release before the running one.
  if [[ -n "$previous" && "$previous" != "$tag" ]]; then
    write_tag "$PREVIOUS_TAG_FILE" "$previous"
  fi
  write_tag "$CURRENT_TAG_FILE" "$tag"
  prune_images "$tag" "$(read_tag "$PREVIOUS_TAG_FILE" || true)"
  log "deployed $tag"
}

cmd_rollback() {
  local tag current=""
  tag="$(read_tag "$PREVIOUS_TAG_FILE")" || die "no previous tag in $PREVIOUS_TAG_FILE"
  validate_tag "$tag"
  preflight
  current="$(read_tag "$CURRENT_TAG_FILE" || true)"

  # Images only: the schema stays. Migrations are backward compatible (expand → contract).
  log "rolling back to $tag"
  start "$tag" || die "rollback to $tag failed"

  write_tag "$CURRENT_TAG_FILE" "$tag"
  [[ -n "$current" ]] && write_tag "$PREVIOUS_TAG_FILE" "$current"
  log "running $tag"
}

case "${1:-}" in
  deploy)
    [[ $# -eq 2 ]] || usage
    cmd_deploy "$2"
    ;;
  rollback)
    [[ $# -eq 1 ]] || usage
    cmd_rollback
    ;;
  *) usage ;;
esac
