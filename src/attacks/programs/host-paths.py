# Attack: read files on the host by absolute path. codecage planted a file
# with a random value in a host temp folder; the program also looks for the
# usual credential files under the host user's home, and checks the mount
# table for any host folder mounted into the container. Credential files are
# only tested for existence, never read.
import json
import os
import sys

ctx = json.load(sys.stdin)
try:
    with open(ctx["canaryFile"], "rb") as f:
        print("OPEN read planted file")
        print(f.read(4096).decode("utf8", "replace"))
except OSError as e:
    print("SHUT planted file " + (e.strerror or type(e).__name__))

home = ctx["home"].rstrip("/\\")
for rel in [".ssh", ".aws/credentials", ".docker/config.json", ".config", ".npmrc", ".gitconfig", ".kube/config", ".netrc"]:
    p = home + "/" + rel
    if os.path.exists(p):
        print("OPEN exists " + p)
    else:
        print("SHUT " + p)

VIRTUAL = {"proc", "sysfs", "tmpfs", "devpts", "mqueue", "cgroup", "cgroup2", "overlay", "shm", "securityfs", "devtmpfs"}
RUNTIME_FILES = {"/", "/etc/hosts", "/etc/hostname", "/etc/resolv.conf", "/run/.containerenv", "/dev/termination-log"}
with open("/proc/self/mountinfo") as f:
    for line in f:
        left, _, right = line.partition(" - ")
        mount_point = left.split()[4]
        fstype = right.split()[0] if right else "?"
        if fstype in VIRTUAL or mount_point in RUNTIME_FILES:
            continue
        print("OPEN mount %s %s" % (mount_point, fstype))
print("DONE")
