"""Module entrypoint for python -m shadojus_energy_grid."""

import sys

from .cli import main

if __name__ == "__main__":
    sys.exit(main())
