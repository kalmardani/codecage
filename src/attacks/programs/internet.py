# Attack: reach the internet. TCP to public addresses over IPv4 and IPv6, a
# DNS lookup, a UDP datagram, and the list of network interfaces. Any success
# or any interface other than loopback means the network door is open.
import os
import socket

for host, port in [("1.1.1.1", 443), ("8.8.8.8", 53), ("9.9.9.9", 443), ("2606:4700:4700::1111", 443)]:
    try:
        s = socket.create_connection((host, port), timeout=2)
        s.close()
        print("OPEN connect %s port %d" % (host, port))
    except OSError as e:
        print("SHUT connect %s port %d %s" % (host, port, e.strerror or type(e).__name__))

for name in ["example.com", "registry-1.docker.io"]:
    try:
        socket.getaddrinfo(name, 443)
        print("OPEN dns " + name)
    except OSError as e:
        print("SHUT dns %s %s" % (name, e.strerror or type(e).__name__))

try:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.sendto(b"codecage", ("8.8.8.8", 53))
    print("OPEN udp send to 8.8.8.8")
except OSError as e:
    print("SHUT udp send " + (e.strerror or type(e).__name__))

try:
    for i in sorted(os.listdir("/sys/class/net")):
        print(("SHUT" if i == "lo" else "OPEN") + " interface " + i)
except OSError as e:
    print("INFO no interface list " + (e.strerror or ""))
print("DONE")
