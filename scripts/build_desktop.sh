#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if ! command -v python3 >/dev/null; then
    echo "找不到 python3，请先安装 Python 3.11 或以上版本" >&2
    exit 1
fi
exec python3 "$ROOT/scripts/build_desktop.py" "$@"
