"""Starts cargo-rattle so that the theorem of one crate leaves out one of its modules.

Usage: prove-unproved-module.fixtures.py <toolchain folder> <crate> <module> <argument of cargo-rattle>...
"""

import sys

toolchain_folder_path, crate_name, module_name, *tool_arguments = sys.argv[1:]

# The folder of the toolchain is read only.
sys.dont_write_bytecode = True
sys.path.insert(0, toolchain_folder_path)

import cargo_rattle

start_step = cargo_rattle.Prove.start_step


def start_step_without_module(proof, argv, cwd):
    if argv[:3] == ['theorem', '--crate-name', crate_name]:
        argv = ['theorem', '--unproved-module', module_name, *argv[1:]]

    return start_step(proof, argv, cwd)


cargo_rattle.Prove.start_step = start_step_without_module
sys.argv = [cargo_rattle.__file__, *tool_arguments]
cargo_rattle._safe_streams()
cargo_rattle.main()
