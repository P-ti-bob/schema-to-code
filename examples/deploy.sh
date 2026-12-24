#!/usr/bin/env bash
# Deploy website
# Generated from an Excalidraw schema.
set -euo pipefail

environments=(staging production)
servers=(web1 web2)

# Start clean: don't inherit these from the environment.
unset -v environment server

_assume_yes=false
_skip_todo=false
declare -A _args=()

# --- Helpers ---
die() { echo "$*" >&2; exit 1; }

on_error() {
  local _status=$?
  # Only report once, from the main shell.
  if (( BASH_SUBSHELL == 0 )); then echo "Stopped: this failed (exit $_status): $1" >&2; exit 1; fi
}
set -E
trap 'on_error "$BASH_COMMAND"' ERR

# Bash can run code hidden in a "number", so check that it really is one.
whole() {
  local _value
  for _value in "$@"; do [[ $_value =~ ^-?(0|[1-9][0-9]*)$ ]] || die "Not a whole number: $_value"; done
}

# Unwritten steps stop the script, unless you pass --skip-todo.
todo() {
  echo "TODO, not written yet: $1" >&2
  [[ $_skip_todo == true ]] || exit 1
}

# ask <variable> <question> <default> [choices...]
ask() {
  local _name=$1 _label=$2 _default=$3 _value _choice
  shift 3
  if [[ -n ${_args[$_name]+set} ]]; then
    _value=${_args[$_name]}
    unset "_args[$_name]"
  else
    printf '%s%s%s: ' "$_label" "${*:+ ($*)}" "${_default:+ [$_default]}" >&2
    IFS= read -r _value || [[ -n $_value ]] || die "No answer for: $_label"
  fi
  _value=${_value:-$_default}
  [[ -n $_value ]] || die "An answer is needed for: $_label"
  if (( $# )); then
    for _choice in "$@"; do
      if [[ $_value == "$_choice" ]]; then printf -v "$_name" %s "$_value"; return; fi
    done
    die "\"$_value\" is not a valid answer for: $_label ($*)"
  fi
  printf -v "$_name" %s "$_value"
}

confirm() {
  local _answer=''
  if [[ $_assume_yes == true ]]; then return; fi
  printf 'About to: %s. Continue? [y/N] ' "$1" >&2
  read -r _answer || true
  is_yes "$_answer" || die "Cancelled."
}

is_yes() { [[ ${1,,} =~ ^(y|yes|true|1|o|oui|vrai)$ ]]; }

parse_args() {
  while (( $# )); do
    case "$1" in
      --help) echo "Usage: $0 [--environment VALUE] [--yes] [--skip-todo]"; exit 0 ;;
      --yes) _assume_yes=true ;;
      --skip-todo) _skip_todo=true ;;
      --environment)
        (( $# >= 2 )) || die "$1 needs a value."
        _name=${1#--}
        _args[${_name//-/_}]=$2
        shift ;;
      *) die "Unknown option: $1 (try --help)" ;;
    esac
    shift
  done
}

# --- Steps to write ---
build_the_site() {
  todo 'build the site'
}

# Asks before touching production
back_up_the_live_site() {
  todo 'back up the live site'
}

# Return 0 for yes, 1 for no.
site_answers() {
  todo 'site answers'
}

roll_back() {
  todo 'roll back'
}

# --- Main ---
main() {
  ask environment environment '' "${environments[@]}"
  build_the_site
  if [[ $environment == production ]]; then
    confirm 'back up the live site'
    back_up_the_live_site
  fi
  for server in "${servers[@]}"; do
    echo "upload to $server"
  done
  if ! site_answers; then
    roll_back
    echo 'Failed (1)' >&2
    exit 1
  fi
}

parse_args "$@"
main
