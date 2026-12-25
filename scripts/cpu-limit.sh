#!/usr/bin/env bash
# Cap gate CPU + IO + memory so the host stays responsive while the turbo
# pipeline (typecheck / test / build across the workspace) runs.
#
# Wrap any turbo invocation: `./scripts/cpu-limit.sh turbo run test`.
# taskset pins turbo AND every child it spawns (tsc, vitest fork workers,
# esbuild) to the same cpuset, so the cap is a HARD kernel guarantee — a
# runaway package cannot escape the budget.
#
# The systemd scope joins build.slice. CPUQuota here is PER INVOCATION; the
# cross-invocation aggregate cap only binds where the machine defines a quota
# on build.slice itself (~/.config/systemd/user/build.slice). Without one,
# concurrent gates are bounded only by taskset pinning them to the same cpuset.
#
# Tunables:
#   BUILD_MAX_CONCURRENCY=N  positive task-concurrency ceiling (optional)
#   BUILD_RESOURCE_AWARE=1   reviewed CI cgroup/affinity/memory budget (opt-in)
#   BUILD_LOCK_FILE=PATH     job-private lock path (default preserves local locking)
#   BUILD_CPU_RESERVE=N      cores to reserve for the rest of the system (default 8)
#   BUILD_MEM_HIGH=12G       soft memory ceiling (systemd-run only; default 12G)
#   BUILD_MEM_MAX=16G        hard memory kill ceiling (systemd-run only; default 16G)
#   BUILD_NODE_HEAP=4096     Node --max-old-space-size MiB (default 4096)
#   BUILD_NO_CAP=1           bypass all caps (debug / idle-machine fast run)
#   BUILD_NO_LOCK=1          skip the machine-wide build-serialization lock
#   BUILD_IO_CLASS=idle      idle (local default) or best-effort (fixed lowest priority 7)
#   BUILD_SCHED_IDLE=0       keep normal scheduling (escape hatch if an idle-
#                            scheduled gate starves under sustained host load)
set -e

# CI must not require the disk to become idle under sustained shared-host load.
# Admit only the local idle default or the lowest normal I/O priority, never realtime.
io_class=${BUILD_IO_CLASS-idle}
case "$io_class" in
  idle|best-effort) ;;
  *) echo '[cpu-limit] BUILD_IO_CLASS must be idle or best-effort' >&2; exit 2 ;;
esac

# The worktrees of a checkout share one turbo cache. TURBO_CACHE_DIR names another one.
if [ -z "${TURBO_CACHE_DIR:-}" ] && command -v git >/dev/null 2>&1; then
  common_git_dir=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)
  if [ -n "$common_git_dir" ]; then
    export TURBO_CACHE_DIR="$(dirname "$common_git_dir")/.turbo/cache"
  fi
fi

if [ -n "$BUILD_NO_CAP" ]; then
  exec "$@"
fi

# Serialize heavy runs machine-wide: concurrent gates in parallel worktrees
# compute identical tasks before either writes the cache; queued, the second run is mostly a cache replay. The lock fd is held
# for the process lifetime; BUILD_LOCK_HELD stops a nested invocation from
# deadlocking on its own lock. BUILD_NO_LOCK=1 opts out.
if [ -z "${BUILD_NO_LOCK:-}" ] && [ -z "${BUILD_LOCK_HELD:-}" ] && command -v flock >/dev/null 2>&1; then
  lock_file="${BUILD_LOCK_FILE:-${TURBO_CACHE_DIR:-/tmp}/.platform-build.lock}"
  lock_parent=$(dirname "$lock_file")
  if { [ -e "$lock_file" ] && [ -w "$lock_file" ]; } || { [ ! -e "$lock_file" ] && [ -d "$lock_parent" ] && [ -w "$lock_parent" ]; }; then
    exec 9>>"$lock_file"
    if ! flock -n 9; then
      echo "[cpu-limit] waiting for machine-wide build lock ($lock_file)" >&2
      flock 9
    fi
    export BUILD_LOCK_HELD=1
  else
    echo "[cpu-limit] build lock unavailable ($lock_file not writable) — running unserialized" >&2
  fi
fi

# nproc is affinity-aware; nproc --all is the physical count. When they differ,
# an outer guard (agent sandbox, container, taskset) already restricted this
# shell — that restriction IS the budget, and subtracting the reserve again
# would double-count (16-core box, 2-CPU affinity, reserve 8 → 1 core).
total=$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 4)
all=$(nproc --all 2>/dev/null || echo "$total")
reserve=${BUILD_CPU_RESERVE:-8}
preserve_affinity=0
if [ "${BUILD_RESOURCE_AWARE:-0}" = 1 ]; then
  script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
  budget=$(node "$script_dir/ci-resource-budget.mjs" --shell) || exit $?
  read -r limit concurrency affinity_count preserve_affinity <<< "$budget"
  # nproc can already incorporate a quota. Affinity is a separate dimension.
  if [ "$affinity_count" -gt 0 ]; then
    total=$affinity_count
  elif [ "$total" -lt "$limit" ]; then
    limit=$total
    if [ "$concurrency" -gt "$limit" ]; then concurrency=$limit; fi
  fi
else
  if [ "$total" -lt "$all" ]; then
    limit=$total
  else
    limit=$((total - reserve))
  fi
  if [ "$limit" -lt 1 ]; then limit=1; fi
  if [ -n "${BUILD_MAX_CONCURRENCY:-}" ]; then
    [[ "$BUILD_MAX_CONCURRENCY" =~ ^[1-9][0-9]*$ && ${#BUILD_MAX_CONCURRENCY} -le 6 ]] || {
      echo '[cpu-limit] BUILD_MAX_CONCURRENCY must be a positive bounded integer' >&2
      exit 2
    }
    if [ "$BUILD_MAX_CONCURRENCY" -lt "$limit" ]; then limit=$BUILD_MAX_CONCURRENCY; fi
  fi
  concurrency=$limit
fi

# Node heap cap — prevents one rollup/tsc worker from ballooning into swap.
heap=${BUILD_NODE_HEAP:-4096}
if [ "${BUILD_RESOURCE_AWARE:-0}" = 1 ]; then heap=2048; fi
export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=${heap}"
# libuv worker pool — keeps incidental thread fan-out sane.
export UV_THREADPOOL_SIZE="${UV_THREADPOOL_SIZE:-4}"
# esbuild is Go: taskset pins it to N cores but it still spawns a goroutine per
# *logical* CPU (it reads the host count, not the cpuset). GOMAXPROCS is the only
# knob that actually bounds its parallelism — without it esbuild floods all cores.
go_default=$limit
if [ "${BUILD_RESOURCE_AWARE:-0}" = 1 ]; then go_default=2; fi
export GOMAXPROCS="${BUILD_GOMAXPROCS:-$go_default}"
# Vitest pool size — keep test workers in lockstep with the core budget so the
# runner doesn't spawn one worker per host CPU inside the taskset window. Set
# BOTH pools: vitest's default pool is 'forks', not 'threads', so capping only
# threads is inert for the default runner.
export VITEST_MAX_FORKS="${BUILD_VITEST_MAX_FORKS:-$limit}"
export VITEST_MAX_THREADS="${BUILD_VITEST_MAX_THREADS:-$limit}"

argv=("$@")
if [ "${argv[0]##*/}" = "turbo" ] && [ "${argv[1]:-}" = "run" ]; then
  if [ "${BUILD_RESOURCE_AWARE:-0}" = 1 ]; then
    # Bound explicit Turbo concurrency too, preserving lower caller caps and
    # leaving package arguments after -- completely untouched.
    filtered=()
    for ((i=0; i<${#argv[@]}; i++)); do
      arg=${argv[$i]}
      if [ "$arg" = -- ]; then filtered+=("${argv[@]:$i}"); break; fi
      case "$arg" in
        --concurrency) i=$((i+1)); value=${argv[$i]:-} ;;
        --concurrency=*) value=${arg#--concurrency=} ;;
        *) filtered+=("$arg"); continue ;;
      esac
      [[ "$value" =~ ^[1-9][0-9]{0,5}$ ]] || { echo '[cpu-limit] resource-aware Turbo concurrency must be a positive bounded integer' >&2; exit 2; }
      if [ "$value" -lt "$concurrency" ]; then concurrency=$value; fi
    done
    argv=("${filtered[@]}")
  fi
  has_concurrency=0
  insert_at=${#argv[@]}
  for i in "${!argv[@]}"; do
    arg=${argv[$i]}
    if [ "$arg" = "--" ]; then
      insert_at=$i
      break
    fi
    case "$arg" in
      --concurrency|--concurrency=*) has_concurrency=1 ;;
    esac
  done
  if [ "$has_concurrency" -eq 0 ]; then
    argv=("${argv[@]:0:$insert_at}" "--concurrency=$concurrency" "${argv[@]:$insert_at}")
  fi
fi

# Build the wrapper chain: systemd-run (mem cgroup) > nice > ionice > taskset.
cmd=()

if command -v systemd-run >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
  mem_high=${BUILD_MEM_HIGH:-12G}
  mem_max=${BUILD_MEM_MAX:-16G}
  cmd+=(systemd-run --user --scope --quiet
        --slice=build.slice
        -p CPUQuota="${limit}00%"
        -p MemoryHigh="$mem_high"
        -p MemoryMax="$mem_max"
        -p CPUWeight=50
        -p IOWeight=50)
fi

if command -v nice >/dev/null 2>&1; then
  cmd+=(nice -n 19)
fi
if command -v ionice >/dev/null 2>&1; then
  if [ "$io_class" = best-effort ]; then
    cmd+=(ionice -c 2 -n 7)
  else
    cmd+=(ionice -c 3)
  fi
fi
# SCHED_IDLE: the kernel gives these processes CPU only when nothing else wants
# it — interactive work always preempts, regardless of how many cores the gate
# is allowed. Stronger than nice 19 (which still competes for a share).
if [ "${BUILD_SCHED_IDLE:-1}" != "0" ] && command -v chrt >/dev/null 2>&1 && chrt --idle 0 true 2>/dev/null; then
  cmd+=(chrt --idle 0)
fi
if [ "$preserve_affinity" -eq 0 ] && [ "$limit" -lt "$total" ] && command -v taskset >/dev/null 2>&1; then
  affinity=$(taskset -pc "$$") || exit 2
  affinity=${affinity##*: }
  selected=()
  IFS=',' read -r -a ranges <<< "$affinity"
  for range in "${ranges[@]}"; do
    [[ "$range" =~ ^[0-9]+(-[0-9]+)?$ ]] || { echo '[cpu-limit] invalid inherited CPU affinity' >&2; exit 2; }
    start=${range%-*}; end=${range#*-}
    for ((cpu=start; cpu<=end && ${#selected[@]}<limit; cpu++)); do selected+=("$cpu"); done
    if [ "${#selected[@]}" -eq "$limit" ]; then break; fi
  done
  [ "${#selected[@]}" -eq "$limit" ] || { echo '[cpu-limit] insufficient inherited CPU affinity' >&2; exit 2; }
  cpu_list=$(IFS=,; echo "${selected[*]}")
  cmd+=(taskset -c "$cpu_list")
fi

# turbo (and other build tools) live in pnpm's local .bin, not in the system PATH.
# systemd-run + taskset drop the shell's PATH, so we must pre-resolve or inject it.
PNPM_BIN="$(pnpm bin 2>/dev/null || true)"
if [[ -n "$PNPM_BIN" && -d "$PNPM_BIN" ]]; then
  export PATH="$PNPM_BIN:$PATH"
fi

echo "[cpu-limit] total=$total reserve=$reserve limit=$limit concurrency=$concurrency heap=${heap}MiB wrappers='${cmd[*]}'" >&2
if [ "${BUILD_RESOURCE_AWARE:-0}" = 1 ]; then
  stage=heavy
  if [ "${argv[0]##*/}" = turbo ] && [ "${argv[1]:-}" = run ]; then
    case "${argv[2]:-}" in typecheck|test|build) stage="turbo:${argv[2]}" ;; esac
  fi
  exec node "$script_dir/measure-ci.mjs" "$stage" -- "${cmd[@]}" "${argv[@]}"
fi
exec "${cmd[@]}" "${argv[@]}"
