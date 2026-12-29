"""Says what the file system below /w grants the user of the container, one line per question."""
import ctypes, fcntl, hashlib, json, mmap, os, shutil, stat, sys, time


def ask(question, answer):
    try:
        print(f'{question}: {answer()}', flush=True)
    except Exception as error:
        print(f'{question}: FAILED {type(error).__name__} {error}', flush=True)


def describe(path):
    st = os.lstat(path)
    return f'{stat.filemode(st.st_mode)} {st.st_uid}:{st.st_gid}'


def write(path, text='x'):
    with open(path, 'w') as file:
        file.write(text)


root = '/w/semantics'
shutil.rmtree(root, ignore_errors=True)
ask('user', lambda: f'{os.getuid()}:{os.getgid()}')
ask('mount', lambda: next(line.strip() for line in open('/proc/mounts') if ' /w ' in line))
ask('root of the mount', lambda: describe('/w'))
ask('file of the host', lambda: describe('/w/from-host.txt'))
ask('read-only file of the host', lambda: describe('/w/read-only.txt'))
ask('mkdir', lambda: os.mkdir(root) or describe(root))
ask('mkdir 0700 and chmod 0700', lambda: os.mkdir(root + '/own', 0o700) or os.chmod(root + '/own', 0o700) or describe(root + '/own'))
ask('new file', lambda: write(root + '/file') or describe(root + '/file'))
ask('chmod 0755', lambda: os.chmod(root + '/file', 0o755) or describe(root + '/file'))
ask('chmod 0444', lambda: os.chmod(root + '/file', 0o444) or describe(root + '/file'))
ask('rename over a file', lambda: write(root + '/new') or write(root + '/old') or os.replace(root + '/new', root + '/old'))
ask('hard link', lambda: os.link(root + '/old', root + '/hard') or os.stat(root + '/hard').st_nlink)
ask('symbolic link', lambda: os.symlink('old', root + '/soft') or open(root + '/soft').read())
ask('names that differ in case', lambda: write(root + '/Case', 'upper') or write(root + '/case', 'lower') or open(root + '/Case').read())
ask('a colon in a name', lambda: write(root + '/a:b') or sorted(os.listdir(root)))


def lock():
    first = open(root + '/lock', 'w')
    second = open(root + '/lock', 'w')
    fcntl.flock(first, fcntl.LOCK_EX | fcntl.LOCK_NB)
    try:
        fcntl.flock(second, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return 'holds'
    return 'NOT EXCLUSIVE'


def inode():
    handle = os.open(root + '/lock', os.O_RDONLY)
    held, there = os.fstat(handle), os.lstat(root + '/lock')
    return (held.st_ino, held.st_dev) == (there.st_ino, there.st_dev)


def shared_map():
    with open(root + '/map', 'w+b') as file:
        file.truncate(4096)
        with mmap.mmap(file.fileno(), 4096) as view:
            view[:4] = b'mmap'
    return open(root + '/map', 'rb').read(4)


ask('flock', lock)
ask('same inode for name and open file', inode)
ask('shared map', shared_map)
ask('umask', lambda: oct(os.umask(0o022)))
