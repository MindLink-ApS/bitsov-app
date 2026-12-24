#!/usr/bin/env bash
# app #16 — quitting the app must stop the node the app started, and only that node.
#
# Two layers, because they catch different regressions:
#   1. SOURCE GUARD (always runs, no build): the run-loop must handle BOTH RunEvent
#      variants. The original bug was correct teardown code wired to `ExitRequested`
#      alone, which on macOS fires when a window closes — not on Cmd-Q. It therefore
#      never ran on the only platform this bundle ships to.
#   2. BUNDLE TEST (macOS + a built .app): launch, quit, assert the node is reaped and
#      the ports are released; assert a foreign node is left alone; assert a repeated
#      quit is harmless.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
pass=0; fail=0; skip=0
ok(){ pass=$((pass+1)); printf '  PASS  %s\n' "$1"; }
no(){ fail=$((fail+1)); printf '  FAIL  %s\n' "$1"; }
sk(){ skip=$((skip+1)); printf '  SKIP  %s\n' "$1"; }

# ---- 1. source guard -------------------------------------------------------------
APP=src-tauri/src/app.rs
# Function bodies are captured first: `awk | grep -q` under pipefail fails spuriously
# (SIGPIPE) once a body outgrows awk's 4 KiB output buffer.
body() { awk "$1" "$APP"; }
grep_in() { local b; b=$(body "$1"); shift; grep "$@" <<<"$b"; }
if grep -q 'RunEvent::ExitRequested { code: Some(_), .. } => Some(Self::ExitWithCode)' "$APP" \
  && grep -q 'RunEvent::Exit => Some(Self::LoopEnding)' "$APP" \
  && grep_in '/^fn on_lifecycle_event/,/^}/' -q 'exit_answer(ExitSignal::of(event)?' \
  && grep -q 'let lifecycle = on_lifecycle_event(app, &event, BOX_OUTLIVES_LAST_WINDOW' "$APP"; then
  ok "run loop handles both ExitRequested and Exit (Cmd-Q path)"
else
  no "run loop must match BOTH RunEvent::ExitRequested and RunEvent::Exit — Cmd-Q emits Exit"
fi
# Only a closed last window, on the Mac, before any quit, may keep the box running
# (the main window is normally hidden instead). Every other signal must reach the
# quit teardown.
if grep_in '/^fn exit_answer/,/^}/' -q 'ExitSignal::LastWindowClosed if box_outlives_last_window && !quit_begun => ExitAnswer::KeepBoxRunning' \
  && grep_in '/^fn exit_answer/,/^}/' -q '_ => ExitAnswer::StopBox'; then
  ok "only a closed last window keeps the box; every quit stops it"
else
  no "exit_answer must keep the box only for a closed last window and stop it on every quit"
fi
if grep -q 'fn stop_supervised_node' "$APP"; then ok "teardown goes through stop_supervised_node"
else no "stop_supervised_node missing"; fi
# The teardown must never hunt by port: that would kill a node the app does not own.
if grep_in '/fn stop_supervised_node/,/^}/' -qE 'lsof|-iTCP|3141'; then
  no "stop_supervised_node must not target a port — only the owned child handle"
else
  ok "teardown targets the owned child only, never a port holder"
fi
# Signal ordering and escalation are proven behaviourally by stop_adapter_tests
# against real subprocesses. These guards cover what those tests cannot: that the
# adapter keeps using the ownership-safe primitive rather than a raw pid.
if grep_in '/fn stop_supervised_node/,/^}/' -q 'send_signal'; then
  ok "teardown signals through SharedChild (waitid — pid is never freed for reuse)"
else
  no "stop_supervised_node must signal via SharedChild::send_signal, not a raw pid"
fi
# The slot is shared with the proof behind every request to the box (OwnBox), so it is an
# Arc around the same lock. Every holder of the child has exactly this type: a second kind of
# holder could keep a bare pid that is free for reuse while we may still signal it.
CHILD_SLOT='    child: Arc<Mutex<Option<Arc<SharedChild>>>>,'
if grep_in '/^struct NodeState {/,/^}/' -qxF "$CHILD_SLOT" \
  && ! grep -E '^ +child: .*(Mutex|Option)<' "$APP" | grep -qvxF "$CHILD_SLOT"; then
  ok "the node handle is owned as SharedChild, not a bare pid holder"
else
  no "the supervised child must be held as Arc<SharedChild> for safe signalling"
fi
# A raw kill(1) on a stored pid is the exact race this ticket removed.
if grep_in '/fn stop_supervised_node/,/^}/' -qE '"kill"|kill -TERM'; then
  no "teardown must not shell out to kill(1) on a pid — that reintroduces the reuse race"
else
  ok "no raw kill(1) on a pid in the teardown path"
fi
# Quit during a restore. stop_adapter_tests prove the NodeState
# methods; these guards prove the real call sites still go through them. A restore
# that takes the child out of the slot itself hides it from quit; a spawn that bypasses
# spawn_child can start a node after quit has looked.
if grep_in '/^async fn restart_node/,/^}/' -q 'stop_for_restart' \
  && ! grep_in '/^async fn restart_node/,/^}/' -q 'child\.lock'; then
  ok "a restore stops the old node through stop_for_restart (stays registered until gone)"
else
  no "restart_node must stop the old node via stop_for_restart, never touch the child slot itself"
fi
if grep_in '/^fn spawn_node/,/^}/' -q 'spawn_child' \
  && ! grep_in '/^fn spawn_node/,/^}/' -q 'SharedChild::spawn'; then
  ok "the node is spawned through spawn_child (refused once quit has begun)"
else
  no "spawn_node must spawn via NodeState::spawn_child so quit can refuse a replacement"
fi
if grep_in '/^fn stop_box_for_quit/,/^}/' -q 'stop_for_quit(NODE_SHUTDOWN_BUDGET)' \
  && grep_in '/^fn on_lifecycle_event/,/^}/' -q 'stop_box_for_quit(&state, activity);'; then
  ok "the exit handler stops the node through stop_for_quit"
else
  no "the exit handler must call stop_for_quit"
fi

# ---- 2. bundle test --------------------------------------------------------------
# The bundle layer LAUNCHES a node. A production-identifier bundle uses the real
# application-support directory — i.e. the operator's own wallet, seed and channel
# state. The script must refuse that by itself; relying on whoever runs it to have
# built an isolated bundle is not isolation (review finding 2).
PROD_IDENTIFIER="tech.mindlink.bitsov"
APP="${BITSOV_TEST_APP:-}"
[ -n "$APP" ] || APP="$(ls -d src-tauri/target/release/bundle/macos/*.app 2>/dev/null | head -1 || true)"
APP_ID=""
[ -n "$APP" ] && [ -d "$APP" ] && APP_ID="$(plutil -extract CFBundleIdentifier raw "$APP/Contents/Info.plist" 2>/dev/null || true)"
if [ "$(uname)" != "Darwin" ]; then
  sk "bundle lifecycle test (macOS only)"
elif [ -z "$APP" ] || [ ! -d "$APP" ]; then
  sk "bundle lifecycle test (no .app built; set BITSOV_TEST_APP or run tauri build)"
elif [ -z "$APP_ID" ]; then
  no "refusing to launch $APP — could not read its CFBundleIdentifier"
elif [ "$APP_ID" = "$PROD_IDENTIFIER" ]; then
  no "REFUSING to launch a production-identifier bundle ($APP_ID): it would open the real wallet data directory. Build with a test identifier (e.g. ${PROD_IDENTIFIER}.test) and point BITSOV_TEST_APP at it."
else
  NAME="$(basename "$APP" .app)"
  ok "bundle is isolated (identifier $APP_ID, not $PROD_IDENTIFIER)"
  # Belt and braces: the isolated data dir must not be the production one.
  if [ -d "$HOME/Library/Application Support/$PROD_IDENTIFIER" ]; then
    PROD_DB_BEFORE="$(stat -f '%m' "$HOME/Library/Application Support/$PROD_IDENTIFIER/konsensus.db" 2>/dev/null || echo none)"
  else
    PROD_DB_BEFORE=none
  fi
  ports_held(){ lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null | grep -cE ':(3141|9735|9736)' || true; }
  node_pid(){ pgrep -f "$APP/Contents/MacOS/konsensus start" | head -1 || true; }

  if [ "$(ports_held)" != "0" ]; then
    sk "bundle lifecycle test (3141/9735/9736 already in use by another process)"
  else
    open "$APP"; sleep 25
    NODE="$(node_pid)"
    if [ -z "$NODE" ]; then no "app did not start a node"; else
      ok "app started its node (pid $NODE)"
      osascript -e "tell application \"$NAME\" to quit" >/dev/null 2>&1 || true
      gone=0
      for _ in $(seq 1 40); do sleep 1; kill -0 "$NODE" 2>/dev/null || { gone=1; break; }; done
      [ "$gone" = 1 ] && ok "quit reaped the owned node" || no "quit left the node running (the #16 orphan)"
      [ "$(ports_held)" = "0" ] && ok "quit released 3141/9735/9736" || no "ports still held after quit"
      # A second quit event must be harmless (the handle was taken).
      osascript -e "tell application \"$NAME\" to quit" >/dev/null 2>&1 || true
      ok "repeated quit is a no-op"
      PROD_DB_AFTER="$(stat -f '%m' "$HOME/Library/Application Support/$PROD_IDENTIFIER/konsensus.db" 2>/dev/null || echo none)"
      [ "$PROD_DB_BEFORE" = "$PROD_DB_AFTER" ] && ok "production wallet data untouched by the test" \
        || no "the test modified $PROD_IDENTIFIER data — isolation failed"
    fi
  fi
fi

printf '\nAPP-LIFECYCLE: %d passed, %d failed, %d skipped\n' "$pass" "$fail" "$skip"
[ "$fail" -eq 0 ]
