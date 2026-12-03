#!/usr/bin/env bash
set -euo pipefail

echo "== partitions"
sinfo

echo
echo "== nodes, with the CPUs and memory each slurmd offers"
sinfo -N -o "%N %T %c %m %e %f"

echo
echo "== the controller's view of one node"
scontrol show node "$(sinfo -N -h -o %N | head -1)"

echo
echo "== scheduler statistics"
sdiag | sed -n '1,25p'
