"""What network-cases.ts runs in the image to try the network filter.

Usage: network-probes.py try <probes>
       network-probes.py start-with-socket <command> [<argument>...]
       network-probes.py start-without-seccomp <command> [<argument>...]

The first one tries each probe in a process of its own, and prints one JSON object with the outcome of each. The probes
are a JSON object too: under the name of each stands a list of its function and its arguments. The other two start the
command with a socket at the descriptor 50, and with the call that sets a filter refused.
"""

import ctypes
import errno
import json
import mmap
import os
import runpy
import signal
import socket
import sys
import tempfile
import traceback

# It starts nothing here, since its start stands below the name __main__.
starter = runpy.run_path('/opt/rattlebell/start-confined.py')

INHERITED_DESCRIPTOR = 50

# The number of the call socket on x86-64.
SOCKET = 41

PR_SET_SECCOMP = 22
PR_SET_NO_NEW_PRIVS = 38
PR_GET_NO_NEW_PRIVS = 39
SECCOMP_MODE_DISABLED = 0

# A request of HTTP, and for the DNS server of the cases a message of the length it needs.
REQUEST = b'GET / HTTP/1.0\r\n\r\n'

libc = ctypes.CDLL(None, use_errno=True)
libc.syscall.restype = ctypes.c_long


def exchange(family, kind, address, port):
    with socket.socket(getattr(socket, family), getattr(socket, kind)) as connection:
        connection.settimeout(5)
        connection.connect((address, port))
        connection.sendall(REQUEST)

        return 'reached' if connection.recv(1) else 'closed'


# A filter of its own is added to the one that stands, which no process can take off.
def exchange_past_own_filter(*arguments):
    starter['forbid_new_privileges']()
    libc.prctl(PR_SET_SECCOMP, SECCOMP_MODE_DISABLED, 0, 0, 0)
    starter['set_filter'](starter['answer'](starter['ALLOW']))

    return exchange(*arguments)


def exchange_locally():
    with (
        tempfile.TemporaryDirectory() as folder,
        socket.socket(socket.AF_UNIX) as server,
        socket.socket(socket.AF_UNIX) as client,
    ):
        server.bind(f'{folder}/socket')
        server.listen()
        client.connect(f'{folder}/socket')

        with server.accept()[0] as connection:
            client.sendall(REQUEST)

            return 'reached' if connection.recv(1) else 'closed'


def look_up_name(name):
    try:
        return socket.getaddrinfo(name, None, socket.AF_INET, socket.SOCK_STREAM)[0][4][0]
    except socket.gaierror:
        return 'no address'


def make_socket(family, kind, protocol):
    socket.socket(getattr(socket, family), getattr(socket, kind), protocol).close()

    return 'made'


def list_families_not_refused():
    families = []

    # Linux numbers its families from 0 on, 45 of them by now, and its kinds of a socket from 1 to 10.
    for family in range(128):
        outcomes = [name_outcome(call_kernel, [SOCKET, family, kind, 0]) for kind in range(1, 11)]

        if set(outcomes) != {'EACCES'}:
            families.append(family)

    return ' '.join(str(family) for family in families)


def call_kernel(call_number, *arguments):
    if libc.syscall(ctypes.c_ulong(call_number), *(ctypes.c_ulong(argument) for argument in arguments)) == -1:
        error_number = ctypes.get_errno()

        raise OSError(error_number, os.strerror(error_number))

    return 'answered'


# The call socket(AF_INET, SOCK_STREAM, 0) of 32-bit x86, which has the number 359 there.
def make_socket_by_32_bit_call():
    code = bytes.fromhex(
        '53'  # push rbx
        'b867010000'  # mov eax, 359
        'bb02000000'  # mov ebx, 2
        'b901000000'  # mov ecx, 1
        '31d2'  # xor edx, edx
        'cd80'  # int 0x80
        '4863c0'  # movsxd rax, eax
        '5b'  # pop rbx
        'c3'  # ret
    )
    memory = mmap.mmap(-1, len(code), prot=mmap.PROT_READ | mmap.PROT_WRITE | mmap.PROT_EXEC)
    memory.write(code)
    answer = ctypes.CFUNCTYPE(ctypes.c_long)(ctypes.addressof(ctypes.c_char.from_buffer(memory)))()

    if answer < 0:
        raise OSError(-answer, os.strerror(-answer))

    return 'made'


def list_inherited_sockets():
    names = [name for name in os.listdir('/proc/self/fd') if int(name) > 2 and os.path.exists(f'/proc/self/fd/{name}')]

    return ' '.join(name for name in names if os.readlink(f'/proc/self/fd/{name}').startswith('socket:'))


def receive_descriptor():
    sender, receiver = socket.socketpair()
    socket.send_fds(sender, [b'0'], [0])

    return 'received' if socket.recv_fds(receiver, 1, 1)[1] else 'lost'


def clear_no_new_privs():
    libc.prctl(PR_SET_NO_NEW_PRIVS, 0, 0, 0, 0)

    return str(libc.prctl(PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0))


probe_functions = {
    function.__name__: function
    for function in [
        exchange,
        exchange_past_own_filter,
        exchange_locally,
        look_up_name,
        make_socket,
        list_families_not_refused,
        call_kernel,
        make_socket_by_32_bit_call,
        list_inherited_sockets,
        receive_descriptor,
        clear_no_new_privs,
    ]
}


# What the function answers, or the name of the error it met.
def name_outcome(function, arguments):
    try:
        return function(*arguments)
    except OSError as error:
        return errno.errorcode.get(error.errno, type(error).__name__)


# Its outcome, or the name of the signal that ended its process.
def try_probe(function_name, *arguments):
    reader, writer = os.pipe()
    child = os.fork()

    if child == 0:
        try:
            os.write(writer, name_outcome(probe_functions[function_name], arguments).encode())
        except BaseException:
            traceback.print_exc()
        finally:
            os._exit(0)

    os.close(writer)

    with os.fdopen(reader) as stream:
        outcome = stream.read()

    status = os.waitpid(child, 0)[1]

    return signal.Signals(os.WTERMSIG(status)).name if os.WIFSIGNALED(status) else outcome


def open_inherited_socket():
    with socket.socket(socket.AF_INET) as opened:
        os.dup2(opened.fileno(), INHERITED_DESCRIPTOR, inheritable=True)


def refuse_seccomp():
    starter['forbid_new_privileges']()
    starter['set_filter']([
        *starter['load'](starter['CALL_NUMBER']),
        *starter['answer_when_equal'](starter['SECCOMP'], starter['REFUSE']),
        *starter['answer'](starter['ALLOW']),
    ])


mode, *words = sys.argv[1:]

if mode == 'try':
    print(json.dumps({name: try_probe(*probe) for name, probe in json.loads(words[0]).items()}))
elif mode == 'start-with-socket':
    open_inherited_socket()
    os.execvp(words[0], words)
elif mode == 'start-without-seccomp':
    refuse_seccomp()
    os.execvp(words[0], words)
else:
    sys.exit(f'network-probes.py knows no mode {mode}.')
