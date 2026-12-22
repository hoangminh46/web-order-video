"""Old name of skillkit/layouts/editorial.py: the plan.py of orders made before the move still imports it."""
import os
import sys

sys.path.insert(0, os.environ.get("SKILLKIT_DIR") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "scripts", "skillkit"))
from layouts.editorial import *  # noqa: E402,F401,F403
