#!/usr/bin/python3 -I
"""Starts cargo-rattle so that a proof takes the crates its orders name from files an earlier proof built.

Usage: take-crates.py <orders file> <argument of cargo-rattle>...

It runs the unchanged tool and replaces the one method that proves a crate. The adapter writes the orders, once it has
checked them against the project. They name the tool by its SHA-256, since another one may prove a crate otherwise.
"""

import hashlib
import json
import os
import sys
import types


def read_file(path):
    with open(path, 'rb') as file:
        return file.read()


# Runs the very bytes it has hashed, so the tool cannot change in between.
def load_tool(path, sha256):
    source = read_file(path)

    if hashlib.sha256(source).hexdigest() != sha256:
        sys.exit(f'take-crates.py: {path} is not the tool this program fits')

    tool = types.ModuleType('cargo_rattle')
    tool.__file__ = path
    sys.modules[tool.__name__] = tool
    exec(compile(source, path, 'exec', dont_inherit=True), tool.__dict__)

    return tool


# Leaves the files where the steps of the crate would have, and tells the tool that a step made them. So the tool hashes
# them, and compares that hash again at the end of the run.
def take_crate(tool, proof, item, built_crates_folder_path, file_hashes):
    name = item['crate'].name
    crate_folder_path = item['pc'].folder

    for file_name, sha256 in file_hashes.items():
        file_path = crate_folder_path / file_name

        os.replace(os.path.join(built_crates_folder_path, name, file_name), file_path)
        proof.note_made([file_path])

        # The steps of the crates before this one ran as the same user since the adapter wrote the file.
        if proof.made.get(str(file_path)) != sha256:
            tool.die(f'{file_name} is not the file that was handed over for the crate {name}')

    # No file above holds the functions of other languages, so the compiler lists them as after the interface step of a
    # proved crate.
    words = proof.feature_flags(name) + proof.interface_words(item, codegen=True)
    proof.list_foreign(item, words, proof.path(item['crate'].root))

    proof.say('Taking', f'{name} from the files of an earlier proof')
    proof.json.emit({'reason': 'crate-taken', 'crate': name})


def replace_prove_crate(tool, orders):
    prove_crate = tool.Prove.prove_crate

    def take_or_prove_crate(proof, item):
        file_hashes = orders['crates'].get(item['crate'].name)

        if file_hashes is None:
            prove_crate(proof, item)
        else:
            take_crate(tool, proof, item, orders['builtCratesFolderPath'], file_hashes)

    tool.Prove.prove_crate = take_or_prove_crate


def run_tool(orders_file_path, tool_arguments):
    orders = json.loads(read_file(orders_file_path))
    tool = load_tool(orders['tool']['path'], orders['tool']['sha256'])

    replace_prove_crate(tool, orders)
    sys.argv = [tool.__file__, *tool_arguments]
    tool._safe_streams()
    tool.main()


if __name__ == '__main__':
    run_tool(sys.argv[1], sys.argv[2:])
