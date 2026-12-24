#!/usr/bin/env python3
# Deploy website
# Generated from an Excalidraw schema.
import os
import shlex
import subprocess
import sys

environments = ["staging", "production"]
servers = ["web1", "web2"]
environment = None
server = None
INPUTS = ["environment"]
options = {}


# --- Helpers ---
class StepError(Exception):
    """A step failed. Raise it from your own steps to follow the failure arrow."""


def die(message, code=1):
    print(message, file=sys.stderr)
    sys.exit(code)


def find_bash():
    """On Windows, "bash" is often WSL, a separate system: prefer Git Bash. SCHEMA_BASH overrides."""
    if os.environ.get("SCHEMA_BASH"):
        return os.environ["SCHEMA_BASH"]
    if os.name != "nt":
        return "bash"
    for folder in ("ProgramFiles", "ProgramW6432", "LocalAppData"):
        for path in ("Git", "Programs/Git"):
            bash = os.path.join(os.environ.get(folder, ""), path, "bin", "bash.exe")
            if os.path.isfile(bash):
                return bash
    die("Git Bash was not found. Install Git for Windows, or set SCHEMA_BASH to the path of bash.exe.")


def execute(command, variables, host, **settings):
    """Runs a shell command with Bash. Variables travel outside the command line, so secrets stay hidden."""
    prelude = []
    environment = dict(os.environ)
    for i, (name, value) in enumerate((variables or {}).items()):
        if value is None:
            prelude.append(f"unset -v {name}")
        elif isinstance(value, list):
            prelude.append(f"{name}=({' '.join(shlex.quote(str(i)) for i in value)})")
        elif host:
            prelude.append(f"{name}={shlex.quote(str(value))}")
        else:
            environment[f"SCHEMA_VAR_{i}"] = str(value)
            prelude.append(f"{name}=$SCHEMA_VAR_{i}; unset SCHEMA_VAR_{i}")
    script = "\n".join([*prelude, command])
    sys.stdout.flush()
    if host:
        script = "\n".join([*prelude, "{", command, "} </dev/null", ""])
        return subprocess.run(["ssh", "--", host, "bash -euo pipefail -s"], input=script.encode(), **settings)
    return subprocess.run([find_bash(), "-euo", "pipefail", "-c", script], env=environment, **settings)


def sh(command, variables=None, host=None, quiet=False):
    hide = {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL} if quiet else {}
    status = execute(command, variables, host, **hide).returncode
    if status:
        raise StepError(f"This failed (exit {status}): {command}")


def attempt(step):
    """True unless the step returns False or raises StepError."""
    try:
        return step() is not False
    except StepError:
        return False


def text(value):
    if value is None:
        raise StepError("A variable was used before it was set.")
    return str(value)


def number(value):
    try:
        return int(text(value))
    except ValueError:
        raise StepError(f"Not a whole number: {value}") from None


def todo(what):
    """Unwritten steps stop the script, unless you pass --skip-todo."""
    print(f"TODO, not written yet: {what}", file=sys.stderr)
    if "skip_todo" not in options:
        sys.exit(1)


def is_yes(value):
    return text(value).lower() in ("y", "yes", "true", "1", "o", "oui", "vrai")


def read_line(prompt):
    print(prompt, end="", file=sys.stderr, flush=True)
    line = sys.stdin.readline()
    return line.rstrip("\r\n") if line else None


def ask(name, label, choices=None, default=None):
    value = options.pop(name, None)
    if value is None:
        hint = (f" ({' '.join(choices)})" if choices else "") + (f" [{default}]" if default else "")
        value = read_line(f"{label}{hint}: ")
        if value is None:
            die(f"No answer for: {label}")
    value = value or default
    if not value:
        die(f"An answer is needed for: {label}")
    if choices and value not in choices:
        die(f'"{value}" is not a valid answer for: {label} ({" ".join(choices)})')
    return value


def confirm(what):
    if "yes" in options:
        return
    if not is_yes(read_line(f"About to: {what}. Continue? [y/N] ") or ""):
        die("Cancelled.")


def parse_args(args):
    while args:
        arg = args.pop(0)
        name = arg[2:].replace("-", "_")
        if arg == "--help":
            print(f"Usage: {sys.argv[0]} [--environment VALUE] [--yes] [--skip-todo]")
            sys.exit(0)
        if arg in ("--yes", "--skip-todo"):
            options[name] = True
        elif arg.startswith("--") and name in INPUTS:
            if not args:
                die(f"{arg} needs a value.")
            options[name] = args.pop(0)
        else:
            die(f"Unknown option: {arg} (try --help)")


# --- Steps to write ---
def build_the_site():
    todo("build the site")


# Asks before touching production
def back_up_the_live_site():
    todo("back up the live site")


# Return True for yes, False for no.
def site_answers():
    todo("site answers")


def roll_back():
    todo("roll back")


# --- Main ---
def main():
    global environment, server
    environment = ask("environment", "environment", choices=environments)
    build_the_site()
    if text(environment) == "production":
        confirm("back up the live site")
        back_up_the_live_site()
    for server in list(servers):
        sh("echo \"upload to $server\"", {"server": server})
    try:
        if not attempt(site_answers):
            raise StepError("Check failed: site answers")
    except Exception as error:  # failure arrow
        print(error, file=sys.stderr)
        roll_back()
        die("Failed (1)", 1)


if __name__ == "__main__":
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    parse_args(sys.argv[1:])
    try:
        main()
    except StepError as error:
        die(f"Stopped: {error}")
