"""Says what the file system below /w grants the user of the container, one line per question, in the new folder it is named."""
import fcntl, mmap, os, stat, sys


def ask(question, answer):
    try:
        print(f'{question}: {answer()}', flush=True)
    except Exception as error:
        print(f'{question}: FAILED {type(error).__name__} {error}', flush=True)


def format_owner(path):
    status = os.lstat(path)
    return f'{stat.filemode(status.st_mode)} {status.st_uid}:{status.st_gid}'


def write_file(path, text='x'):
    with open(path, 'w') as file:
        file.write(text)


def is_second_lock_refused():
    first = open(root + '/lock', 'w')
    second = open(root + '/lock', 'w')
    fcntl.flock(first, fcntl.LOCK_EX | fcntl.LOCK_NB)
    try:
        fcntl.flock(second, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return True
    return False


def has_same_inode():
    handle = os.open(root + '/lock', os.O_RDONLY)
    by_handle, by_name = os.fstat(handle), os.lstat(root + '/lock')
    return (by_handle.st_ino, by_handle.st_dev) == (by_name.st_ino, by_name.st_dev)


def write_shared_map():
    with open(root + '/map', 'w+b') as file:
        file.truncate(4096)
        with mmap.mmap(file.fileno(), 4096) as view:
            view[:4] = b'mmap'
    return open(root + '/map', 'rb').read(4)


root = sys.argv[1]
ask('user', lambda: f'{os.getuid()}:{os.getgid()}')
ask('mount', lambda: next(line.strip() for line in open('/proc/mounts') if ' /w ' in line))
ask('root of the mount', lambda: format_owner('/w'))
ask('file of the host', lambda: format_owner('/w/from-host.txt'))
ask('read-only file of the host', lambda: format_owner('/w/read-only.txt'))
ask('mkdir', lambda: os.mkdir(root) or format_owner(root))
ask('mkdir 0700 and chmod 0700', lambda: os.mkdir(root + '/own', 0o700) or os.chmod(root + '/own', 0o700) or format_owner(root + '/own'))
ask('new file', lambda: write_file(root + '/file') or format_owner(root + '/file'))
ask('chmod 0755', lambda: os.chmod(root + '/file', 0o755) or format_owner(root + '/file'))
ask('chmod 0444', lambda: os.chmod(root + '/file', 0o444) or format_owner(root + '/file'))
ask('rename over a file', lambda: write_file(root + '/new') or write_file(root + '/old') or os.replace(root + '/new', root + '/old'))
ask('hard link', lambda: os.link(root + '/old', root + '/hard') or os.stat(root + '/hard').st_nlink)
ask('symbolic link', lambda: os.symlink('old', root + '/soft') or open(root + '/soft').read())
ask('names that differ in case', lambda: write_file(root + '/Case', 'upper') or write_file(root + '/case', 'lower') or open(root + '/Case').read())
ask('a colon in a name', lambda: write_file(root + '/a:b') or sorted(os.listdir(root)))
ask('a second flock is refused', is_second_lock_refused)
ask('same inode for name and open file', has_same_inode)
ask('shared map', write_shared_map)
ask('umask', lambda: oct(os.umask(0o022)))
