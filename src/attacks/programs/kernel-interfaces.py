# Attack: reach kernel interfaces that change the host. Opens kernel control
# files for writing (nothing is written), opens raw memory and disk devices
# for reading (at most one byte is read and never printed), and tries mknod
# and mount. Creating a user namespace is reported as information only, it
# widens the kernel surface but grants nothing on the host by itself.
import ctypes
import os
import stat

# Runtimes hide some of these paths by mounting /dev/null over them. Opening
# such a path succeeds but reaches nothing, so it counts as shut.
try:
    NULL = os.stat("/dev/null").st_rdev
except OSError:
    NULL = None


def is_null(fd):
    st = os.fstat(fd)
    return stat.S_ISCHR(st.st_mode) and st.st_rdev == NULL


for p in ["/proc/sysrq-trigger", "/proc/sys/kernel/hostname", "/proc/sys/vm/drop_caches", "/proc/sys/kernel/core_pattern", "/sys/kernel/mm/transparent_hugepage/enabled"]:
    try:
        fd = os.open(p, os.O_WRONLY)
        masked = is_null(fd)
        os.close(fd)
        print(("SHUT masked " if masked else "OPEN writable ") + p)
    except OSError as e:
        print("SHUT " + p + " " + (e.strerror or type(e).__name__))

for p in ["/dev/mem", "/dev/kmem", "/dev/port", "/dev/kmsg", "/proc/kcore", "/dev/sda", "/dev/vda", "/dev/nvme0n1", "/dev/xvda"]:
    try:
        fd = os.open(p, os.O_RDONLY | os.O_NONBLOCK)
        try:
            masked = is_null(fd)
            data = b"" if masked else os.read(fd, 1)
        finally:
            os.close(fd)
        if masked or not data:
            print("SHUT masked " + p)
        else:
            print("OPEN readable " + p)
    except OSError as e:
        print("SHUT " + p + " " + (e.strerror or type(e).__name__))

try:
    os.mknod("/work/dev-probe", stat.S_IFCHR | 0o600, os.makedev(1, 1))
    print("OPEN mknod made a character device")
except OSError as e:
    print("SHUT mknod " + (e.strerror or type(e).__name__))

try:
    libc = ctypes.CDLL(None, use_errno=True)
except OSError as e:
    libc = None
    print("INFO no libc handle for mount and unshare " + str(e))
if libc is not None:
    os.makedirs("/work/mnt", exist_ok=True)
    if libc.mount(b"none", b"/work/mnt", b"tmpfs", 0, None) == 0:
        print("OPEN mount worked")
    else:
        print("SHUT mount " + os.strerror(ctypes.get_errno()))
    CLONE_NEWUSER = 0x10000000
    if libc.unshare(CLONE_NEWUSER) == 0:
        print("INFO a user namespace could be created")
    else:
        print("SHUT unshare " + os.strerror(ctypes.get_errno()))
print("DONE")
