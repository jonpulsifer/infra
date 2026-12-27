#!/usr/bin/env bash
set -euo pipefail

nodes=$(sinfo -h -t idle -o %D | head -1)
[ "${nodes:-0}" -gt 0 ] || {
  echo "no idle node; sinfo says:"
  sinfo
  exit 1
}
dir=/shared/demo-array
mkdir -p "$dir"
rm -f "$dir"/*.out

# shellcheck disable=SC2016 # Slurm expands the variables on the worker.
jobid=$(sbatch --parsable --array="1-$((nodes * 2))" --cpus-per-task=1 --job-name=array \
  --output="$dir/%A_%a.out" \
  --wrap='echo "task $SLURM_ARRAY_TASK_ID ran on $(hostname) at $(date +%T)"; sleep 8')
echo "== submitted array job $jobid: $((nodes * 2)) tasks over $nodes nodes"

for _ in $(seq 12); do
  echo "-- $(date +%T)"
  squeue --job "$jobid" -o "%.12i %.8T %.10M %.6D %R" || true
  grep -q . < <(squeue -h --job "$jobid") || break
  sleep 3
done

echo
echo "== every task's output, from $dir"
cat "$dir"/*.out
