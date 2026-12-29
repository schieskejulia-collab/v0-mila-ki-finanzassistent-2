#!/usr/bin/env python3
"""Local defence in depth. Not filesystem, user, cgroup or namespace isolation."""
import ctypes as C
import ctypes.util
import errno
import os
import resource
import sys

def install():
    if sys.platform != "linux" or not ctypes.util.find_library("seccomp"):
        raise RuntimeError("Linux libseccomp required")
    # Applies to this process and all descendants, cannot silently run unguarded.
    libc=C.CDLL(None,use_errno=True)
    if libc.prctl(38,1,0,0,0)!=0:   # PR_SET_NO_NEW_PRIVS
        raise RuntimeError("no_new_privs failed")
    sc=C.CDLL(ctypes.util.find_library("seccomp"),use_errno=True)
    sc.seccomp_init.argtypes=[C.c_uint32]; sc.seccomp_init.restype=C.c_void_p
    sc.seccomp_syscall_resolve_name.argtypes=[C.c_char_p];sc.seccomp_syscall_resolve_name.restype=C.c_int
    sc.seccomp_rule_add.argtypes=[C.c_void_p,C.c_uint32,C.c_int,C.c_uint];sc.seccomp_rule_add.restype=C.c_int
    sc.seccomp_load.argtypes=[C.c_void_p];sc.seccomp_load.restype=C.c_int
    sc.seccomp_release.argtypes=[C.c_void_p];sc.seccomp_release.restype=None
    ctx=sc.seccomp_init(0x7fff0000) # default allow; targeted deny, not a full sandbox
    if not ctx: raise RuntimeError("seccomp init failed")
    try:
        # No sockets (including UNIX client sockets), no asynchronous I/O bypasses.
        # socketpair remains allowed for isolated in-process IPC.
        for name in ("socket","socketcall","connect","bind","listen","accept","accept4",
                     "sendto","recvfrom","sendmsg","recvmsg","sendmmsg","recvmmsg",
                     "io_uring_setup","io_uring_enter","io_uring_register",
                     "ptrace","process_vm_readv","process_vm_writev","pidfd_getfd"):
            nr=sc.seccomp_syscall_resolve_name(name.encode())
            if nr == -1: # absent syscall on supported architecture
                if name in ("socket","connect","io_uring_setup"): raise RuntimeError("required syscall not resolved")
                continue
            if sc.seccomp_rule_add(ctx,0x00050000|errno.EPERM,nr,0)!=0: raise RuntimeError("seccomp rule failed")
        if sc.seccomp_load(ctx)!=0: raise RuntimeError("seccomp load failed")
    finally: sc.seccomp_release(ctx)
    # File-size and CPU limits are per process; no aggregate disk/RAM quota.
    for which,limit in [(resource.RLIMIT_CORE,0),(resource.RLIMIT_FSIZE,64*1024*1024),
                        (resource.RLIMIT_CPU,90),(resource.RLIMIT_NOFILE,256)]:
        soft,hard=resource.getrlimit(which)
        value=limit if hard==resource.RLIM_INFINITY else min(limit,hard)
        resource.setrlimit(which,(value,value))

def main():
    if len(sys.argv)<2 or not os.path.isabs(sys.argv[1]): return 125
    # The caller provides a deliberate minimal environment and a private cwd.
    os.umask(0o077)
    try: install()
    except Exception: return 125
    os.execv(sys.argv[1],sys.argv[1:])

if __name__=="__main__": sys.exit(main())
