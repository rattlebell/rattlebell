#!/usr/bin/python3 -I
"""Starts a command as another user, with no socket but a local one.

Usage: start-confined.py <user id> <group id> <command> [<argument>...]

Root starts it. The network goes before the user changes: a process of that user that still runs may trace another one,
and could open a socket in it for as long as no filter stands. Where a step fails, the command does not start, and
nothing the command starts can take the filter off again.
"""

import ctypes
import os
import signal
import struct
import sys

# The operations of linux/bpf_common.h the filter is made of.
LOAD_WORD = 0x20
JUMP_IF_EQUAL = 0x15
JUMP_IF_AT_LEAST = 0x35
RETURN = 0x06

# The offsets in struct seccomp_data of linux/seccomp.h. The kernel takes the family of a socket as an int, which is the
# lower half of the first argument.
CALL_NUMBER = 0
ARCHITECTURE = 4
FIRST_ARGUMENT = 16

ALLOW = 0x7FFF0000
KILL_PROCESS = 0x80000000
# The call answers the errno EACCES, which socket(2) names for a socket one may not create.
REFUSE = 0x00050000 | 13

AUDIT_ARCH_X86_64 = 0xC000003E
# From here on stand the calls of the x32 ABI, which are those of x86-64 under other numbers.
X32_CALLS_START = 0x40000000

AF_UNIX = 1

# The numbers of the system calls of x86-64.
SOCKET = 41
SOCKETPAIR = 53
SECCOMP = 317
REFUSED_CALLS = {
    # They open and use a socket without the calls the filter sees.
    'io_uring_setup': 425,
    'io_uring_enter': 426,
    'io_uring_register': 427,
    # They take over a socket that another process has opened.
    'recvmsg': 47,
    'recvmmsg': 299,
    'pidfd_getfd': 438,
    # It can have the kernel look up a DNS name.
    'request_key': 249,
}

PR_SET_NO_NEW_PRIVS = 38
SECCOMP_SET_MODE_FILTER = 1
# Without it, a kernel before 5.16 slows each process that has a filter.
SECCOMP_FILTER_FLAG_SPEC_ALLOW = 4

libc = ctypes.CDLL(None, use_errno=True)


# The struct sock_fprog of linux/filter.h.
class FilterProgram(ctypes.Structure):
    _fields_ = [('instruction_count', ctypes.c_ushort), ('instructions', ctypes.c_char_p)]


# An instruction is its operation, how many instructions it skips where its comparison holds and where it does not, and
# its value.
def build_load(offset):
    return [(LOAD_WORD, 0, 0, offset)]


def build_answer(verdict):
    return [(RETURN, 0, 0, verdict)]


def build_answer_when_equal(value, verdict):
    return [(JUMP_IF_EQUAL, 0, 1, value), *build_answer(verdict)]


def build_answer_unless_equal(value, verdict):
    return [(JUMP_IF_EQUAL, 1, 0, value), *build_answer(verdict)]


def build_answer_when_at_least(value, verdict):
    return [(JUMP_IF_AT_LEAST, 0, 1, value), *build_answer(verdict)]


def build_network_filter():
    refused_calls = [
        instruction
        for call_number in REFUSED_CALLS.values()
        for instruction in build_answer_when_equal(call_number, REFUSE)
    ]

    return [
        # Each architecture numbers its calls anew, and an x86-64 kernel may take those of 32-bit x86 too.
        *build_load(ARCHITECTURE),
        *build_answer_unless_equal(AUDIT_ARCH_X86_64, KILL_PROCESS),
        *build_load(CALL_NUMBER),
        *build_answer_when_at_least(X32_CALLS_START, KILL_PROCESS),
        *refused_calls,
        # The two calls that make a socket skip the answer to every other call.
        (JUMP_IF_EQUAL, 2, 0, SOCKET),
        (JUMP_IF_EQUAL, 1, 0, SOCKETPAIR),
        *build_answer(ALLOW),
        *build_load(FIRST_ARGUMENT),
        *build_answer_when_equal(AF_UNIX, ALLOW),
        *build_answer(REFUSE),
    ]


def call_kernel(function, *arguments):
    if function(*(ctypes.c_ulong(argument) for argument in arguments)) == -1:
        error_number = ctypes.get_errno()

        raise OSError(error_number, os.strerror(error_number))


# The filter refuses to make a socket, and not to use one that is open.
def close_inherited_descriptors():
    for name in os.listdir('/proc/self/fd'):
        if int(name) > 2:
            try:
                os.close(int(name))
            except OSError:
                # The one that read this list, which is closed by now.
                pass


def forbid_new_privileges():
    call_kernel(libc.prctl, PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0)


def set_filter(instructions):
    # Each is a struct sock_filter of linux/filter.h.
    packed_instructions = b''.join(struct.pack('<HBBI', *instruction) for instruction in instructions)
    program = FilterProgram(len(instructions), packed_instructions)

    call_kernel(
        libc.syscall,
        SECCOMP,
        SECCOMP_SET_MODE_FILTER,
        SECCOMP_FILTER_FLAG_SPEC_ALLOW,
        ctypes.addressof(program),
    )


def change_user(user_id, group_id):
    os.setgroups([])
    os.setresgid(group_id, group_id, group_id)
    os.setresuid(user_id, user_id, user_id)


def replace_process(command):
    # Python ignores both signals, and the command would go on to ignore them.
    signal.signal(signal.SIGPIPE, signal.SIG_DFL)
    signal.signal(signal.SIGXFSZ, signal.SIG_DFL)
    os.execvp(command[0], command)


def start_confined(user_id, group_id, command):
    steps = [
        ('its inherited descriptors could not be closed', close_inherited_descriptors),
        ('no_new_privs could not be set', forbid_new_privileges),
        ('its network filter could not be set', lambda: set_filter(build_network_filter())),
        ('its user could not be set', lambda: change_user(user_id, group_id)),
        ('it could not be run', lambda: replace_process(command)),
    ]

    for fault, take_step in steps:
        try:
            take_step()
        except OSError as error:
            sys.exit(f'start-confined.py: {command[0]} did not start, since {fault}: {error.strerror}')


if __name__ == '__main__':
    start_confined(int(sys.argv[1]), int(sys.argv[2]), sys.argv[3:])
