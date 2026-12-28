import { dockerRunFailedExitCodes } from './faults.ts';

// The port of the container the launcher answers bell on, which no program in the container can listen on itself.
export const LAUNCHER_PORT = 49152;

// Runs in the container above the program, called as <port> <program> <argument>..., and ends with the status of the
// program. A program often listens on 127.0.0.1 of the container alone, where no published port leads, so the launcher
// listens on the published one and answers one line per connection:
// - LIST: the ports something in the container listens on, on one line.
// - OPEN <port>: from then on the connection is one to that port.
// It never reads what it relays, and a line it does not know ends the connection.
export const launcherScript = String.raw`
import os, signal, socket, subprocess, sys, threading, time

LAUNCHER_PORT = int(sys.argv[1])
LISTEN_STATE = '0A'
REQUEST_MAX_BYTES = 32
ANSWER_GRACE_SECONDS = 1
BELL_GRACE_SECONDS = 5

# Docker ends with them itself where it starts no container or no launcher in it.
DOCKER_STATUSES = (${dockerRunFailedExitCodes.join(', ')})

has_answered = threading.Event()

# The threads that still carry an answer of the program to bell.
answering = set()


def list_ports():
    ports = set()
    for path in ('/proc/net/tcp', '/proc/net/tcp6'):
        try:
            with open(path) as table:
                for line in table.readlines()[1:]:
                    fields = line.split()
                    if fields[3] == LISTEN_STATE:
                        ports.add(int(fields[1].rsplit(':', 1)[1], 16))
        except FileNotFoundError:
            pass
    ports.discard(LAUNCHER_PORT)
    return sorted(ports)


def pump(source, target):
    try:
        while chunk := source.recv(65536):
            target.sendall(chunk)
    except OSError:
        pass
    try:
        target.shutdown(socket.SHUT_WR)
    except OSError:
        pass


def relay(client, port):
    try:
        program = socket.create_connection(('localhost', port))
    except OSError:
        return
    with program:
        asking = threading.Thread(target=pump, args=(client, program), daemon=True)
        asking.start()
        answering.add(threading.current_thread())
        pump(program, client)
        answering.discard(threading.current_thread())
        asking.join()


def read_request(client):
    request = b''
    while not request.endswith(b'\n') and len(request) < REQUEST_MAX_BYTES:
        byte = client.recv(1)
        if not byte:
            break
        request += byte
    return request.decode('ascii', 'replace').split()


def serve(client):
    with client:
        try:
            request = read_request(client)
            if request == ['LIST']:
                client.sendall((' '.join(map(str, list_ports())) + '\n').encode())
                has_answered.set()
            elif len(request) == 2 and request[0] == 'OPEN' and request[1].isdecimal():
                relay(client, int(request[1]))
        except (OSError, OverflowError):
            pass


def accept(listener):
    while True:
        try:
            client, _ = listener.accept()
        except OSError:
            time.sleep(0.1)
            continue
        threading.Thread(target=serve, args=(client,), daemon=True).start()


# A signal goes to the whole group, and the program alone decides how it ends.
STOP_SIGNALS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGQUIT)


def restore_signals():
    for stop_signal in STOP_SIGNALS:
        signal.signal(stop_signal, signal.SIG_DFL)


def end_with(status):
    # Bell has to have met the launcher by then, so it knows whose status it is.
    if status in DOCKER_STATUSES:
        has_answered.wait(BELL_GRACE_SECONDS)
    os._exit(status)


listener = socket.socket()
listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
listener.bind(('0.0.0.0', LAUNCHER_PORT))
listener.listen(128)
threading.Thread(target=accept, args=(listener,), daemon=True).start()

for stop_signal in STOP_SIGNALS:
    signal.signal(stop_signal, signal.SIG_IGN)

# Of the init of the container, not of the shell bell runs in.
os.environ.pop('TINI_KILL_PROCESS_GROUP', None)

try:
    program = subprocess.Popen(sys.argv[2:], preexec_fn=restore_signals)
except OSError as error:
    print(f'bell: cannot start {sys.argv[2]}: {error.strerror}', file=sys.stderr, flush=True)
    end_with(127)

status = program.wait()

# What the program answered last is still on its way when it ends right after.
deadline = time.monotonic() + ANSWER_GRACE_SECONDS
for thread in list(answering):
    thread.join(max(0, deadline - time.monotonic()))

end_with(128 - status if status < 0 else status)
`;
