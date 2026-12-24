"""The machine-wide queue for heavy work, Python side. Same tickets and rules as scripts/heavy-queue.mjs: change both together."""
import os
import re
import sys
import threading
import time
from contextlib import contextmanager

APP_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BEAT_S, POLL_S, STALE_S, SETTLE_S = 5, 1, 60, 0.3
LABELS = {"transcribe": "chép lời", "render": "render"}


def _rank(name):
    """Sort key: renders first, then the project that started first (the time its owner name ends in)."""
    queued, _, kind, owner = name.split("-", 3)
    since = re.search(r"-(\d{13})$", owner)
    return kind != "render", int(since.group(1) if since else queued), name


def _ahead(folder, name, kind):
    count = 0
    names = set(os.listdir(folder))
    for other in names:
        m = re.match(r"\d+-\d+-([a-z]+)-", other)
        # HEAVY_SHARED=1 (set by the server on machines up to 16 GB): one heavy job of any kind at a time.
        if not m or other == name or other.endswith(".run") or (os.environ.get("HEAVY_SHARED") != "1" and m.group(1) != kind):
            continue
        if other + ".run" not in names and _rank(other) > _rank(name):
            continue
        try:
            count += time.time() - os.path.getmtime(os.path.join(folder, other)) < STALE_S
        except OSError:
            pass  # finished just now
    return count


@contextmanager
def heavy_slot(kind):
    folder = os.environ.get("HEAVY_QUEUE_DIR") or os.path.join(APP_ROOT, "data", "heavy-queue")
    name = f"{int(time.time() * 1000)}-{os.getpid()}-{kind}-{os.environ.get('HEAVY_OWNER') or 'khac'}"
    ticket = os.path.join(folder, name)

    def touch():
        with open(ticket, "w"):
            pass

    try:
        os.makedirs(folder, exist_ok=True)
        touch()
    except OSError as exc:
        print(f"Không dùng được hàng chờ việc nặng ({exc}), chạy luôn.", file=sys.stderr, flush=True)
        yield
        return
    done = threading.Event()

    def beat():
        while not done.wait(BEAT_S):
            try:
                touch()
            except OSError:
                pass  # next beat

    beater = threading.Thread(target=beat, daemon=True)
    beater.start()
    try:
        time.sleep(SETTLE_S)
        last = 0
        while (ahead := _ahead(folder, name, kind)) > 0:
            if ahead != last:
                print(f"[Hàng chờ] Đang chờ tới lượt {LABELS.get(kind, kind)}, còn {ahead} việc nặng phía trước. "
                      "Không phải bị treo: cứ chờ, đừng chạy thêm bản khác.", file=sys.stderr, flush=True)
            last = ahead
            time.sleep(POLL_S)
        try:
            with open(ticket + ".run", "w"):
                pass
        except OSError:
            pass  # others may start alongside; better than not running
        yield
    finally:
        done.set()
        beater.join()
        for file in (ticket, ticket + ".run"):
            try:
                os.remove(file)
            except OSError:
                pass
