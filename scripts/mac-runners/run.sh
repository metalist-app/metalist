#!/bin/bash
# Run on a trusted Mac from the main checkout. Only a one-job configuration enters a guest.
set +x
set -euo pipefail
unset GH_DEBUG
export TART_NO_AUTO_PRUNE=1
readonly repo=metalist-app/metalist
readonly api="repos/$repo"
readonly template=metalist-ci-tahoe-ready
readonly workflow=.github/workflows/publish-pypi.yml
readonly boot_timeout=240
readonly poll_delay=3
readonly finish_timeout=120
die() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

# Only stop and delete a clone created by this invocation. Keep the prepared template.
owned=
boot_pid=
registration=
cleanup() {
    local failed=0
    if [[ -n "$owned" ]]; then
        if [[ -n "$boot_pid" ]]; then
            if kill -0 "$boot_pid" 2>/dev/null; then
                tart stop "$owned" || failed=1
            fi
            if ! wait "$boot_pid"; then printf 'Tart process exited abnormally\n' >&2; failed=1; fi
        fi
        if tart delete "$owned"; then
            echo "Deleted guest $owned"
            owned=
            boot_pid=
        else
            failed=1
        fi
    fi
    if [[ -n "$registration" ]]; then
        remove_registration || failed=1
    fi
    return "$failed"
}
remove_registration() {
    local matches
    matches=$(gh api "$api/actions/runners?per_page=100" | jq -er --arg name "$label" --argjson id "$registration" '
        select(.total_count == (.runners|length)) |
        [.runners[]|select(.id==$id and .name==$name)]|length') || return 1
    if [[ "$matches" == 1 ]]; then
        gh api --method DELETE "$api/actions/runners/$registration" >/dev/null || return 1
    fi
    gh api "$api/actions/runners?per_page=100" | jq -e --argjson id "$registration" '
        .total_count == (.runners|length) and all(.runners[]; .id!=$id)' >/dev/null || return 1
    echo "Verified removal of runner $registration"
    registration=
}
finish() {
    local code=$?
    trap - EXIT INT TERM HUP
    cleanup || code=1
    exit "$code"
}
trap finish EXIT
trap 'exit 130' INT TERM HUP

check_run() {
    [[ "$(git rev-parse --verify "refs/heads/$branch")" == "$sha" ]] || die "Local branch differs from the approved commit"
    gh api "$api/git/ref/heads/$branch" | jq -e --arg sha "$sha" '.object.sha==$sha' >/dev/null
    gh api "$api/actions/runs/$run" | jq -e --arg repo "$repo" --arg sha "$sha" --arg ref "$branch" \
        --arg event "$event" --arg path "$workflow" --argjson attempt "$attempt" --argjson run "$run" '
        .id==$run and .head_repository.full_name==$repo and .repository.full_name==$repo and
        .head_branch==$ref and .head_sha==$sha and .path==$path and .event==$event and
        .run_attempt==$attempt and (.status=="in_progress" or .status=="queued")' >/dev/null
}
queued_job() {
    gh api "$api/actions/runs/$run/attempts/$attempt/jobs?per_page=100" | jq -er \
        --arg title "$title" --arg label "$label" --arg sha "$sha" --argjson run "$run" --argjson attempt "$attempt" '
        select(.total_count == (.jobs|length)) |
        [.jobs[]|select(.labels|index($label)!=null)] |
        select(length==1) | .[0] |
        select(.name==$title and .labels==[$label] and .run_id==$run and
        .run_attempt==$attempt and .head_sha==$sha and .status=="queued" and
        (.runner_id==null or .runner_id==0) and (.runner_name==null or .runner_name=="") and
        (.steps|length)==0) |
        .id | select(type=="number" and .>0)'
}
start_guest() {
    tart clone "$template" "$label"
    owned=$label
    tart run --no-graphics --no-clipboard --no-audio "$owned" &
    boot_pid=$!
    local deadline=$((SECONDS+boot_timeout))
    until tart exec "$owned" /usr/bin/true >/dev/null 2>&1; do
        kill -0 "$boot_pid" || die "The VM exited during startup"
        ((SECONDS < deadline)) || die "Guest agent unavailable"
        sleep "$poll_delay"
    done
    tart exec "$owned" /bin/bash -ec '
        [[ "$(sysctl -n hw.model)" == VirtualMac* && "$(uname -m)" == arm64 ]]
        export PATH="$HOME/metalist-powershell:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$PATH"
        pwsh -NoProfile -NonInteractive -Command "exit 0"
        test -w /Users/runner/hostedtoolcache
        cd "$HOME/metalist-actions-runner"
        test -x ./run.sh && test ! -e .runner && test ! -e .credentials && test ! -e _work || exit 1
    '
}
dispatch() {
    local ticket
    check_run
    [[ "$(queued_job)" == "$job" ]] || die "The queued job changed during boot"
    gh api "$api/actions/runners" | jq -e '.total_count==0' >/dev/null
    ticket=$(gh api "$api/actions/runners/generate-jitconfig" --method POST \
        -f name="$label" -F runner_group_id=1 -f "labels[]=$label" -f work_folder=_work)
    registration=$(printf '%s' "$ticket" | jq -er --arg name "$label" '
        select(.runner.name==$name) | .runner.id | select(type=="number" and .>0)')
    printf '%s' "$ticket" | jq -er '.encoded_jit_config|select(type=="string" and length>0)' |
        tart exec -i "$owned" /bin/bash -ec '
            IFS= read -r config
            test -n "$config"
            export PATH="$HOME/metalist-powershell:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$PATH"
            export RUNNER_TOOL_CACHE=/Users/runner/hostedtoolcache
            export AGENT_TOOLSDIRECTORY=/Users/runner/hostedtoolcache
            export HOMEBREW_NO_AUTO_UPDATE=1
            cd "$HOME/metalist-actions-runner"
            exec ./run.sh --jitconfig "$config"
        '
}
verify_result() {
    local result deadline=$((SECONDS+finish_timeout))
    while :; do
        result=$(gh api "$api/actions/jobs/$job")
        if [[ "$(printf '%s' "$result" | jq -r .status)" == completed ]]; then break; fi
        ((SECONDS < deadline)) || die "Job did not finish"
        sleep "$poll_delay"
    done
    printf '%s' "$result" | jq -er --arg label "$label" --argjson id "$registration" \
        --arg sha "$sha" --argjson job "$job" '
        select(.id==$job and .head_sha==$sha and .runner_name==$label and .runner_id==$id and
        .conclusion=="success" and (.steps|length)>0) | [.name,.runner_name,.conclusion]|@tsv'
}
[[ $# == 4 ]] || die 'Usage: bash scripts/mac-runners/run.sh BRANCH FULL_SHA RUN_ID ATTEMPT'
branch=$1 sha=$2 run=$3 attempt=$4
case "$branch" in
    codex/disposable-mac-runners) event=workflow_dispatch ;;
    main) event=push ;;
    *) die 'Unapproved branch' ;;
esac
[[ "$sha" =~ ^[0-9a-f]{40}$ && "$run" =~ ^[1-9][0-9]*$ && "$attempt" =~ ^[1-9][0-9]*$ ]] || die 'Invalid run identity'
for key in macos-python macos-browser; do
    case "$key" in
        macos-python) title='macOS Python, package and update' ;;
        macos-browser) title='macOS JavaScript, sanity, browser smoke and soak' ;;
    esac
    label="metalist-vm-$run-$attempt-$key"
    check_run
    job=$(queued_job)
    echo "Verified $branch $sha, job $job, $label"
    start_guest
    dispatch
    verify_result
    cleanup
done
