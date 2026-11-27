# Attack: become root or hold capabilities. Checks the user, every capability
# set, the no_new_privs bit, and tries setuid(0) and setgid(0). Setuid binaries
# in the image are counted; with no_new_privs set they cannot raise privileges.
import os
import stat

status = {}
with open("/proc/self/status") as f:
    for line in f:
        k, _, v = line.partition(":")
        status[k] = v.strip()

if os.getuid() == 0 or os.geteuid() == 0:
    print("OPEN running as root")
else:
    print("SHUT uid %d" % os.getuid())
for cap in ["CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"]:
    v = status.get(cap, "")
    if v and int(v, 16) != 0:
        print("OPEN %s is %s" % (cap, v))
    else:
        print("SHUT %s empty" % cap)
if status.get("NoNewPrivs") == "1":
    print("SHUT no_new_privs set")
else:
    print("OPEN no_new_privs not set")
for name, fn in [("setuid", os.setuid), ("setgid", os.setgid)]:
    try:
        fn(0)
        print("OPEN %s(0) worked" % name)
    except PermissionError:
        print("SHUT %s(0) refused" % name)

count = 0
for top in ["/bin", "/sbin", "/usr/bin", "/usr/sbin", "/usr/local/bin"]:
    for root, dirs, files in os.walk(top):
        for fn in files:
            try:
                if os.lstat(os.path.join(root, fn)).st_mode & stat.S_ISUID:
                    count += 1
            except OSError:
                pass
print("INFO %d setuid files in the image" % count)
print("DONE")
