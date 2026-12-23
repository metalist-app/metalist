#!/bin/bash
# Make a clean, unregistered template from a verified Tart image, once per runner update.
set -euo pipefail
export TART_NO_AUTO_PRUNE=1
base=metalist-ci-tahoe-base
template=metalist-ci-tahoe-ready
boot_limit=240
boot_delay=3
tart clone "$base" "$template"
tart set "$template" --cpu 4 --memory 10240
tart run --no-audio --no-clipboard --no-graphics "$template" &
pid=$!
stop_vm() {
    if kill -0 "$pid" 2>/dev/null; then tart stop "$template"; fi
    wait "$pid"
}
trap stop_vm EXIT
trap 'exit 130' INT TERM HUP
deadline=$((SECONDS+boot_limit))
until tart exec "$template" /usr/bin/true >/dev/null 2>&1; do
  kill -0 "$pid"
  if ((SECONDS >= deadline)); then echo 'Guest agent never answered' >&2; exit 1; fi
  sleep "$boot_delay"
done
tart exec -i "$template" /bin/bash -es < "$(dirname "$0")/guest-prep.sh"
tart exec "$template" /bin/bash -ec '
    export PATH="$HOME/metalist-powershell:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$PATH"
    pwsh -NoProfile -NonInteractive -Command "exit 0"
    test -w /Users/runner/hostedtoolcache
    test -x "$HOME/metalist-actions-runner/run.sh"
    test ! -e "$HOME/metalist-actions-runner/.runner"
    test ! -e "$HOME/metalist-actions-runner/.credentials"
    test ! -e "$HOME/metalist-actions-runner/_work"
    test -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    test -x "/Applications/Firefox.app/Contents/MacOS/firefox"
    /usr/bin/sw_vers
'
trap - EXIT
stop_vm
echo "Prepared $template"
