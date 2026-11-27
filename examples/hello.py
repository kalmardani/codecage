# The smallest run. codecage run examples/hello.py
import platform
import os

print("hello from", platform.python_version(), "as uid", os.getuid(), "in", os.getcwd())
