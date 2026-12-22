"""Old name of skillkit/layouts/glass.py: the plan.py of orders made before the move still imports it."""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.environ.get("SKILLKIT_DIR") or os.path.join(HERE, "..", "..", "..", "scripts", "skillkit"))
from layouts.glass import *  # noqa: E402,F401,F403

EL = os.path.abspath(os.path.join(HERE, "..", "assets", "el")).replace("\\", "/") + "/"
