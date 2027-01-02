"""What entry-cases.ts runs in the image as the user of the checker, to find texts in all that user can read.

Usage: find-texts.py <texts>

The texts are a JSON object that holds each in hex by its name, so the arguments of this process hold none of them. It
prints one JSON object with the sorted paths of the files that hold each text. It reads every file of the image and of the
shared memory, and the arguments and the environment of each process.
"""

import json
import os
import stat
import sys

# Each is a file system of its own. What the container has beside them is the source of the cases and what the kernel
# makes up.
SEARCHED_FOLDERS = ['/', '/dev/shm']
PROCESS_FILE_NAMES = ['cmdline', 'environ']


def list_image_files():
    for searched_folder in SEARCHED_FOLDERS:
        device = os.stat(searched_folder).st_dev

        for folder, folder_names, file_names in os.walk(searched_folder):
            folder_names[:] = [name for name in folder_names if os.lstat(os.path.join(folder, name)).st_dev == device]

            for file_name in file_names:
                path = os.path.join(folder, file_name)

                if stat.S_ISREG(os.lstat(path).st_mode):
                    yield path


def list_process_files():
    for process_id in filter(str.isdigit, os.listdir('/proc')):
        name = 'self' if int(process_id) == os.getpid() else process_id

        for file_name in PROCESS_FILE_NAMES:
            yield f'/proc/{name}/{file_name}'


# Empty for a file the user may not read, and for one of a process that has ended.
def read_file(path):
    try:
        with open(path, 'rb') as file:
            return file.read()
    except (PermissionError, FileNotFoundError, ProcessLookupError):
        return b''


texts = {name: bytes.fromhex(text) for name, text in json.loads(sys.argv[1]).items()}
found_paths = {name: [] for name in texts}

for path in [*list_image_files(), *list_process_files()]:
    content = read_file(path)

    for name, text in texts.items():
        if text in content:
            found_paths[name].append(path)

print(json.dumps({name: sorted(paths) for name, paths in found_paths.items()}))
