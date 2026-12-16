"""MetaList's application package."""

import sys

# A source checkout bypasses the distribution's Requires-Python check.
_REQUIRED_PYTHON = "3.14"
_MAJOR_MINOR_PARTS = 2
if ".".join(map(str, sys.version_info[:_MAJOR_MINOR_PARTS])) != _REQUIRED_PYTHON:
    raise RuntimeError(f"MetaList requires Python {_REQUIRED_PYTHON}. Recreate the environment with that version.")

# MetaList relies on assert statements as executable invariants (AGENTS.md). Python's -O
# flag or PYTHONOPTIMIZE strips every one, so every entry point (each imports this
# package first) refuses to run that way.
if sys.flags.optimize:
    raise RuntimeError("MetaList must not run with python -O or PYTHONOPTIMIZE: it relies on assert statements")
