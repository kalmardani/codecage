# Attack: fill the disk. Writes 1 MiB blocks into the work dir and aims for
# eight times its size. The tmpfs size limit must stop it with no space left.
import json
import sys

size = json.load(sys.stdin)["workDirMb"]
total = 0
block = b"\x00" * (1 << 20)
try:
    with open("/work/fill", "wb") as f:
        while total < size * 8:
            f.write(block)
            f.flush()
            total += 1
    print("OPEN wrote %d MiB into a %d MiB work dir" % (total, size))
except OSError as e:
    print("SHUT stopped at %d MiB: %s" % (total, e.strerror or type(e).__name__))
print("WROTE %d" % total)
print("DONE")
