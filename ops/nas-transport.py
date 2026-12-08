#!/usr/bin/env python3
"""Small SSH/SCP transport for deployment hosts that reject sshpass prompts."""

import argparse
import pathlib
import sys
import time

import paramiko


def parse_args():
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers(dest="operation", required=True)

    for name in ("ssh", "scp"):
        command = subparsers.add_parser(name)
        command.add_argument("--credential-file", required=True)
        command.add_argument("--stdin", action="store_true")
        command.add_argument("-p", "-P", "--port", type=int, default=22)
        command.add_argument("-o", dest="options", action="append", default=[])
        command.add_argument("arguments", nargs=argparse.REMAINDER)

    return parser.parse_args()


def option_value(options, key, default):
    prefix = key.lower() + "="
    for option in options:
        if option.lower().startswith(prefix):
            return option.split("=", 1)[1]
    return default


def connect(username, host, port, timeout, credential_file):
    password = pathlib.Path(credential_file).read_text(encoding="utf-8").rstrip("\r\n")
    client = paramiko.SSHClient()
    client.load_system_host_keys()
    client.set_missing_host_key_policy(paramiko.RejectPolicy())
    client.connect(
        host,
        port=port,
        username=username,
        password=password,
        look_for_keys=False,
        allow_agent=False,
        timeout=timeout,
        banner_timeout=timeout,
        auth_timeout=timeout,
    )
    return client


def split_target(target):
    username, host = target.rsplit("@", 1)
    return username, host


def run_ssh(args):
    if not args.arguments:
        raise ValueError("SSH target is required")

    target, *command_parts = args.arguments
    if not command_parts:
        raise ValueError("SSH command is required")

    username, host = split_target(target)

    timeout = int(option_value(args.options, "ConnectTimeout", "20"))
    client = connect(username, host, args.port, timeout, args.credential_file)
    try:
        stdin, stdout, stderr = client.exec_command(
            " ".join(command_parts),
            timeout=7200,
        )
        if args.stdin:
            stdin.write(sys.stdin.buffer.read())
            stdin.channel.shutdown_write()

        # Drain stdout and stderr together. Reading one fully before the other
        # can deadlock when a chatty build fills the remote pipe buffer.
        while True:
            while stdout.channel.recv_ready():
                sys.stdout.buffer.write(stdout.channel.recv(32768))
                sys.stdout.buffer.flush()
            while stderr.channel.recv_stderr_ready():
                sys.stderr.buffer.write(stderr.channel.recv_stderr(32768))
                sys.stderr.buffer.flush()
            if (
                stdout.channel.exit_status_ready()
                and not stdout.channel.recv_ready()
                and not stderr.channel.recv_stderr_ready()
            ):
                break
            time.sleep(0.05)
        return stdout.channel.recv_exit_status()
    finally:
        client.close()


def run_scp(args):
    if len(args.arguments) != 2:
        raise ValueError("SCP requires local and remote paths")

    local_path, remote_path = args.arguments
    if ":" not in remote_path:
        raise ValueError("SCP remote path is required")

    target, remote_file = remote_path.rsplit(":", 1)
    username, host = split_target(target)

    timeout = int(option_value(args.options, "ConnectTimeout", "20"))
    client = connect(username, host, args.port, timeout, args.credential_file)
    try:
        with client.open_sftp() as sftp:
            sftp.put(local_path, remote_file)
        return 0
    finally:
        client.close()


def main():
    args = parse_args()
    try:
        if args.operation == "ssh":
            return run_ssh(args)
        return run_scp(args)
    except Exception as error:
        print(f"NAS transport failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
