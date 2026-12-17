#!/usr/bin/env bash
set -euo pipefail

DEPT="${1:-${TERRITOIRE_DEPT:-80}}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"

cd "$ROOT_DIR"
export TERRITOIRE_DEPT="$DEPT"

echo "=== Pré-collecte territoire pour le département ${DEPT} ==="
python3 "${SCRIPT_DIR}/fetch-sante-sources.py" "$DEPT"
python3 "${SCRIPT_DIR}/fetch-laposte-sources.py" "$DEPT"
python3 "${SCRIPT_DIR}/fetch-gendarmerie-sources.py" "$DEPT"
python3 "${SCRIPT_DIR}/fetch-decheteries-sources.py" "$DEPT"
python3 "${SCRIPT_DIR}/fetch-france-services-sources.py" "$DEPT"

echo "=== Consolidation territoire (Node) pour le département ${DEPT} ==="
node "${SCRIPT_DIR}/update-territoire.mjs" "$DEPT"
