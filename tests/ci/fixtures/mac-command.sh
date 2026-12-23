#!/bin/bash
set -euo pipefail
cmd=${0##*/}
if [[ "$*" == *temporary_placeholder* ]]; then echo "temporary_placeholder"; exit 1; fi
case "$cmd" in
    git) echo "$SHA";;
    tart)
        case "$1" in
          clone) test ! -f "$STATE/vm"; echo "$3" > "$STATE/vm";;
          run)
             [[ "$*" == "run --no-graphics --no-clipboard --no-audio $(cat "$STATE/vm")" ]]
             echo "$$" > "$STATE/pid"; while [[ -f "$STATE/pid" ]]; do /bin/sleep .1; done;;
          exec)
             test -e "$STATE/pid" || exit 1
             if [[ "$CASE" == missing_pwsh && "$*" == *"pwsh -NoProfile"* ]]; then exit 1; fi
             if [[ "$CASE" == dirty_guest && "$*" == *"test ! -e .credentials"* ]]; then exit 1; fi
             if [[ "$2" == -i ]]; then
                 IFS= read -r received
                 [[ "$received" == temporary_placeholder ]] || exit 1
                 if [[ "$CASE" == failed_guest ]]; then exit 1; fi
                 if [[ "$CASE" != residual ]]; then unlink "$STATE/registered"; fi
             fi;;
          stop) unlink "$STATE/pid";;
          delete) [[ "$(cat "$STATE/vm")" == "$2" ]]; unlink "$STATE/vm";;
          *) exit 1;;
        esac;;
    gh)
        label=metalist-vm-123-1-macos-python
        title='macOS Python, package and update'
        if [[ -e "$STATE/next" ]]; then label=metalist-vm-123-1-macos-browser; title='macOS JavaScript, sanity, browser smoke and soak'; fi
        case "$2" in
          */git/ref/*) jq -n --arg s "$SHA" '{object:{sha:$s}}';;
          */runs/123)
            jq -n --arg s "$SHA" --arg c "$CASE" --arg branch "$BRANCH" '
              {id:123, head_repository:{full_name:"metalist-app/metalist"},
               repository:{full_name:"metalist-app/metalist"}, head_branch:$branch, head_sha:$s,
               path:".github/workflows/publish-pypi.yml", event:"workflow_dispatch", run_attempt:1, status:"in_progress"} |
              if $c=="main_push" then .event="push"
              elif $c=="fork" then .head_repository.full_name="fork/metalist"
              elif $c=="stale" then .head_sha="unknown"
              elif $c=="wrong_event" then .event="pull_request"
              elif $c=="attempt" then .run_attempt=2
              elif $c=="path" then .path="another.yml"
              elif $c=="finished" then .status="completed"
              else . end';;
          */jobs\?*)
            if [[ "$CASE" == wrong_label ]]; then label=other; fi
            if [[ "$CASE" == race && -f "$STATE/vm" ]]; then label=other; fi
            jq -n --arg l "$label" --arg s "$SHA" --arg t "$title" --arg c "$CASE" '
              {jobs:[{id:88, name:$t, labels:[$l], run_id:123, run_attempt:1, head_sha:$s,
                      status:"queued", runner_id:0, steps:[]}]} |
              if $c=="ambiguous" then .jobs += .jobs
              elif $c=="shared_label" then .jobs += [(.jobs[0] | .id=89 | .name="unrelated")]
              elif $c=="assigned" then .jobs[0].runner_id=4
              elif $c=="wrong_name" then .jobs[0].runner_name="different"
              elif $c=="steps" then .jobs[0].steps=[{}]
              else . end |
              .total_count=(.jobs|length) | if $c=="incomplete" then .total_count+=1 else . end';;
          */runners|*/runners\?*)
            if [[ "$CASE" == other_runner ]]; then echo '{"total_count":1,"runners":[{"name":"someone_else","id":71}]}'
            elif [[ -f "$STATE/registered" ]]; then jq -n --arg name "$(cat "$STATE/registered")" '{total_count:1,runners:[{name:$name,id:42}]}'
            else echo '{"total_count":0,"runners":[]}'; fi;;
          */runners/generate-jitconfig)
            test "$(cat "$STATE/vm")" == "$label"
            [[ "$*" == *"name=$label"* && "$*" == *"labels[]=$label"* ]]
            echo "$label" >> "$STATE/launched"
            echo "$label" > "$STATE/registered"
            jq -n --arg name "$label" '{runner:{name:$name,id:42},encoded_jit_config:"temporary_placeholder"}';;
          */jobs/88)
            touch "$STATE/next"
            jq -n --arg l "$label" --arg s "$SHA" --arg c "$CASE" '{id:88,head_sha:$s,status:"completed",runner_name:$l,runner_id:42,steps:[{}],conclusion:"success"} |
              if $c=="red" then .conclusion="failure" elif $c=="wrong_runner" then .runner_id=13 else . end';;
          --method) [[ "$3" == DELETE && "$4" == repos/metalist-app/metalist/actions/runners/42 ]]; unlink "$STATE/registered";;
          *) exit 1;;
        esac;;
    sleep) /bin/sleep .1;;
    *) exit 1;;
esac
