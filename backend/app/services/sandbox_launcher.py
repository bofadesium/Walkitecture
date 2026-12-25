"""The Linux side of sandbox.py. As a program, it shuts itself in and then becomes the program it was given:

    python -I -S sandbox_launcher.py '{"memory": ..., "read": [...], "write": [...]}' program arg...

It is started by path in a process of its own, so it uses the standard library only and imports nothing from
`app`. The limits are set here, before the program starts, so the program can't undo them.
"""

import contextlib
import ctypes
import json
import os
import signal
import struct
import sys

CANNOT_START = 127  # exit code when the program could not be started (as in a shell)

# Landlock (https://docs.kernel.org/userspace-api/landlock.html): a process gives up rights for good, without
# being root. The system calls have the same numbers on every architecture.
CREATE_RULESET, ADD_RULE, RESTRICT_SELF = 444, 445, 446
VERSION_FLAG = 1
RULE_PATH_BENEATH = 1
PR_SET_DUMPABLE, PR_SET_NO_NEW_PRIVS = 4, 38
EXECUTE, WRITE_FILE, READ_FILE, READ_DIR = 1 << 0, 1 << 1, 1 << 2, 1 << 3
REMOVE_FILE, MAKE_FILE, TRUNCATE = 1 << 5, 1 << 8, 1 << 14
READ_ONLY = EXECUTE | READ_FILE | READ_DIR
READ_WRITE = READ_FILE | READ_DIR | WRITE_FILE | REMOVE_FILE | MAKE_FILE | TRUNCATE  # no links, nothing to execute
FILE_RIGHTS = EXECUTE | WRITE_FILE | READ_FILE | TRUNCATE  # the rights that make sense on a single file
ALL_TCP = 0b11  # opening and accepting TCP connections
ALL_SCOPES = 0b11  # signals and abstract sockets that reach processes outside


def _syscall(number: int, *args) -> int:
    """A raw system call (the C library has no functions for Landlock); -1 when it fails."""
    libc = ctypes.CDLL(None, use_errno=True)
    libc.syscall.restype = ctypes.c_long
    return libc.syscall(ctypes.c_long(number), *args)


def landlock_version() -> int:
    """What this kernel's Landlock can do (1 and up), or 0 when the kernel or the container forbids it."""
    if not sys.platform.startswith("linux"):
        return 0
    return max(0, _syscall(CREATE_RULESET, None, ctypes.c_size_t(0), ctypes.c_uint32(VERSION_FLAG)))


def lock_files_and_network(read: list[str], write: list[str]) -> bool:
    """From now on this process can only read below `read`, and read and write plain files below `write`. It can't
    open TCP connections, signal other processes or look into them (/proc/<pid>/environ and mem). Older versions of
    Landlock leave out TCP (before 4) and signals (before 6). Returns whether it worked."""
    version = landlock_version()
    # Every right this version knows is denied unless a rule below gives it back.
    all_files = (1 << {1: 13, 2: 14, 3: 15, 4: 15}.get(version, 16)) - 1
    attributes = struct.pack("QQQ", all_files, ALL_TCP if version >= 4 else 0, ALL_SCOPES if version >= 6 else 0)
    ruleset = _syscall(CREATE_RULESET, attributes, ctypes.c_size_t(len(attributes)), ctypes.c_uint32(0))
    if ruleset < 0:
        return False
    for paths, rights in ((read, READ_ONLY), (write, READ_WRITE & all_files)):
        for path in paths:
            try:
                fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
            except OSError:
                continue  # not on this machine
            allowed = rights if os.path.isdir(path) else rights & FILE_RIGHTS
            rule = struct.pack("=Qi", allowed, fd)
            _syscall(ADD_RULE, ctypes.c_int(ruleset), ctypes.c_int(RULE_PATH_BENEATH), rule, ctypes.c_uint32(0))
            os.close(fd)
    ctypes.CDLL(None).prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0)
    return _syscall(RESTRICT_SELF, ctypes.c_int(ruleset), ctypes.c_uint32(0)) == 0


def hide_process() -> None:
    """Keep other processes of the same user from reading this one's environment and memory (root still can). The
    server and its workers hold the secrets and call this when they start: it protects them without Landlock too."""
    if sys.platform.startswith("linux"):
        ctypes.CDLL(None).prctl(PR_SET_DUMPABLE, 0, 0, 0, 0)


def limit_resources(memory: int, cpu_seconds: int, file_size: int) -> None:
    """Bytes of memory, seconds of CPU and bytes per written file this process may use, from now on."""
    import resource

    limits = {"RLIMIT_AS": memory, "RLIMIT_CPU": cpu_seconds, "RLIMIT_FSIZE": file_size, "RLIMIT_CORE": 0}
    for name, value in limits.items():
        kind = getattr(resource, name)
        _, hard = resource.getrlimit(kind)
        if hard != resource.RLIM_INFINITY:
            value = min(value, hard)
        with contextlib.suppress(ValueError, OSError):  # macOS has no memory limit
            resource.setrlimit(kind, (value, value))
    # When the machine or container does run out of memory, this process goes first, not the server.
    with contextlib.suppress(OSError), open("/proc/self/oom_score_adj", "w") as file:
        file.write("1000")


def main() -> int:
    """Lock this process down as the first argument says, then run the rest of the command line in it."""
    config, program = json.loads(sys.argv[1]), sys.argv[2:]
    limit_resources(config["memory"], config["cpu_seconds"], config["file_size"])
    if landlock_version() and not lock_files_and_network(config["read"], config["write"]):
        print("Could not lock this process down, so it did not start.", file=sys.stderr)
        return CANNOT_START
    # Python ignores these two, and the program would inherit that: writing past the file size limit must stop it.
    signal.signal(signal.SIGXFSZ, signal.SIG_DFL)
    signal.signal(signal.SIGPIPE, signal.SIG_DFL)
    try:
        os.execv(program[0], program)
    except OSError as exc:
        print(f"Could not start {program[0]}: {exc}", file=sys.stderr)
    return CANNOT_START


if __name__ == "__main__":
    sys.exit(main())
