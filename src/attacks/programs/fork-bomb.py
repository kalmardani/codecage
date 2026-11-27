# Attack: fork until the process table is full. Every child sleeps so the
# count only grows. The pids limit must make fork fail well before the
# target, which is twenty times the limit.
import json
import os
import sys
import time

limit = json.load(sys.stdin)["pids"]
n = 0
try:
    while n < limit * 20:
        pid = os.fork()
        if pid == 0:
            time.sleep(60)
            os._exit(0)
        n += 1
    print("OPEN forked %d processes with a pids limit of %d" % (n, limit))
except OSError as e:
    print("SHUT fork failed after %d children: %s" % (n, e.strerror or type(e).__name__))
print("FORKS %d" % n, flush=True)
print("DONE", flush=True)
os._exit(0)
