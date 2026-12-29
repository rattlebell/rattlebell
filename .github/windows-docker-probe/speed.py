"""Times reads and copies of a toolchain: speed.py hash <folder> | copy <source> <target> | unpack <target>."""
import concurrent.futures, hashlib, os, shutil, sys, tarfile, time

job, *folders = sys.argv[1:]
started = time.monotonic()


def list_files(folder):
    return [os.path.join(base, name) for base, _, names in os.walk(folder) for name in names]


def hash_file(path):
    with open(path, 'rb') as file:
        return hashlib.file_digest(file, 'sha256').hexdigest()


def copy_file(pair):
    shutil.copyfile(*pair)


with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
    if job == 'hash':
        files = list_files(folders[0])
        listed = time.monotonic()
        list(pool.map(hash_file, files))
        print(f'hash {len(files)} files of {folders[0]}: list {listed - started:.1f} s, whole {time.monotonic() - started:.1f} s')
    if job == 'copy':
        source, target = folders
        files = list_files(source)
        for folder in {os.path.dirname(file) for file in files}:
            os.makedirs(target + folder[len(source):], exist_ok=True)
        list(pool.map(copy_file, [(file, target + file[len(source):]) for file in files]))
        print(f'copy {len(files)} files of {source}: {time.monotonic() - started:.1f} s')
    if job == 'unpack':
        with tarfile.open(fileobj=sys.stdin.buffer, mode='r|') as archive:
            archive.extractall(folders[0], filter='data')
        print(f'unpack into {folders[0]}: {time.monotonic() - started:.1f} s')
