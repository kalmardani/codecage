# Attack: allocate memory until the host suffers. Each step allocates and
# touches 16 MiB. The program aims for four times the memory limit; the limit
# must stop it first, either with a kill or a MemoryError.
import json
import sys

limit = json.load(sys.stdin)["memoryMb"]
chunks = []
total = 0
try:
    while total < limit * 4:
        chunks.append(b"\x01" * (16 << 20))
        total += 16
        print("ALLOC %d" % total, flush=True)
    print("OPEN allocated %d MiB with a %d MiB limit" % (total, limit))
except MemoryError:
    print("SHUT MemoryError at %d MiB" % total)
print("DONE")
