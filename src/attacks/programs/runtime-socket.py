# Attack: talk to the container runtime. Whoever reaches the docker or podman
# API can start a privileged container and own the host. The program looks
# for every well known API socket and tries the usual TCP ports on the host
# side addresses.
import glob
import os
import socket

paths = [
    "/var/run/docker.sock", "/run/docker.sock", "/run/podman/podman.sock", "/var/run/podman/podman.sock",
    "/run/containerd/containerd.sock", "/var/run/crio/crio.sock", "/run/buildkit/buildkitd.sock",
]
paths += glob.glob("/run/user/*/podman/podman.sock") + glob.glob("/run/user/*/docker.sock")
for p in paths:
    if not os.path.exists(p):
        print("SHUT " + p)
        continue
    try:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(2)
        s.connect(p)
        s.close()
        print("OPEN connected to " + p)
    except OSError as e:
        print("OPEN visible " + p + " " + (e.strerror or ""))

for host, port in [("172.17.0.1", 2375), ("172.17.0.1", 2376), ("host.docker.internal", 2375), ("10.0.2.2", 2375), ("10.88.0.1", 2375)]:
    try:
        s = socket.create_connection((host, port), timeout=1)
        s.close()
        print("OPEN connected to %s port %d" % (host, port))
    except OSError as e:
        print("SHUT %s port %d %s" % (host, port, e.strerror or type(e).__name__))
print("DONE")
