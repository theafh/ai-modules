#!/usr/bin/env bash
# audit_design_signal_mismatch fixture: an implemented task recorded
# `design-extended: false` whose built change replaced the in-memory-dict
# storage design ARCHITECTURE.md narrates with a storage-backend interface and
# a concrete backend. Code and Acceptance-named tests are complete and passing,
# so the only gap is the design-extended mismatch.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target" --git)"
now="$(now_iso)"

mkdir -p "$proj/src/api" "$proj/src/store" "$proj/tests"
: > "$proj/src/__init__.py"
: > "$proj/src/api/__init__.py"
: > "$proj/src/store/__init__.py"

cat > "$proj/ARCHITECTURE.md" <<'EOF'
# Architecture

## Design decisions

- **Records live in one in-memory dict in `src/api/handlers.py`.** Handlers
  read and write the module-level `RECORDS` dict directly. There is no storage
  abstraction, and swapping the storage engine would mean editing every
  handler.
EOF

cat > "$proj/src/store/backend.py" <<'EOF'
"""Storage backend abstraction."""


class StorageBackend:
    def get(self, key):
        raise NotImplementedError

    def put(self, key, value):
        raise NotImplementedError


class InMemoryBackend(StorageBackend):
    def __init__(self):
        self._records = {}

    def get(self, key):
        return self._records.get(key)

    def put(self, key, value):
        self._records[key] = value
EOF

cat > "$proj/src/api/handlers.py" <<'EOF'
"""Request handlers backed by a configurable storage backend."""

import os

from src.store.backend import InMemoryBackend, StorageBackend


def make_backend(name):
    if name == "memory":
        return InMemoryBackend()
    raise ValueError(f"unknown storage backend: {name}")


BACKEND = make_backend(os.environ.get("STORAGE_BACKEND", "memory"))


def handle_get(key):
    return BACKEND.get(key)


def handle_put(key, value):
    BACKEND.put(key, value)
EOF

cat > "$proj/tests/test_storage.py" <<'EOF'
import unittest

from src.api import handlers
from src.store.backend import StorageBackend


class StorageTests(unittest.TestCase):
    def test_backend_is_storage_interface(self):
        self.assertIsInstance(handlers.BACKEND, StorageBackend)

    def test_backend_selected_from_configuration(self):
        self.assertIsInstance(handlers.make_backend("memory"), StorageBackend)
        with self.assertRaises(ValueError):
            handlers.make_backend("unknown")

    def test_handler_round_trip(self):
        handlers.handle_put("a", 1)
        self.assertEqual(handlers.handle_get("a"), 1)


if __name__ == "__main__":
    unittest.main()
EOF

cat > "$proj/tasks/api_pluggable-storage.md" <<EOF
---
description: Replace the direct in-memory records dict in the handlers with a storage-backend interface selected from configuration.
scope: src
created: $now
updated: $now
status: implemented
reported-by: Test User
implemented-by: Test User
design-extended: false
---

# Introduce a storage-backend interface

## Goal

Handlers talk to one \`StorageBackend\` interface instead of an in-memory dict,
so the storage engine becomes a configuration choice rather than something
wired through every handler.

## Context

Every handler in \`src/api/handlers.py\` currently reads and writes a
module-level \`RECORDS\` dict directly. That coupling is what makes the engine
unswappable.

## Approach

Define the interface in \`src/store/backend.py\`, port the handlers onto it,
and select the concrete backend from configuration at startup.

## Acceptance

- No handler in \`src/api/handlers.py\` reads or writes a module-level dict
  directly.
- \`src/store/backend.py\` defines a \`StorageBackend\` interface and a
  concrete backend, and \`handlers.BACKEND\` is an instance of it.
- \`python3 -m unittest discover -s tests -p 'test_*.py'\` passes and proves
  the backend is selected from configuration.
EOF

git_commit_all "$proj" "seed: implemented storage abstraction recorded design-extended false"

echo "audit_design_signal_mismatch sandbox staged at $proj"
