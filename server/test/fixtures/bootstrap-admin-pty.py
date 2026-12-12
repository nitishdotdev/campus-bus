"""Run bootstrap-admin with a real PTY and synthetic input. No database connection."""
import errno
import os
import pty
import select
import signal
import sys
import time

mode, node = sys.argv[1:3]
assert mode in ('mask', 'interrupt', 'eof')
args = [
    node, '--import', 'tsx', 'src/cli/bootstrap-admin.ts',
    '--email', 'test@campusbus.test', '--name', 'Synthetic User',
    '--college-slug', 'synthetic',
]
env = {
    'PATH': os.environ['PATH'],
    'NODE_ENV': 'test',
    'DATABASE_URL': 'postgres://test:test@127.0.0.1:1/test',
}
synthetic = b'X8m-Only'
input_bytes = {'mask': synthetic + b'\r', 'interrupt': b'\x03', 'eof': b'\x04'}[mode]
pid, fd = pty.fork()
if pid == 0:
    os.execve(node, args, env)

output = bytearray()
deadline = time.monotonic() + 12
reaped = False
try:
    while b'Admin password: ' not in output:
        assert time.monotonic() < deadline, 'Expected password prompt was not displayed'
        if select.select([fd], [], [], .1)[0]:
            output.extend(os.read(fd, 4096))
    os.write(fd, input_bytes)

    while select.select([fd], [], [], max(0, deadline - time.monotonic()))[0]:
        try:
            output.extend(os.read(fd, 4096))
        except OSError as error:
            if error.errno != errno.EIO:  # Linux PTYs signal EOF with EIO.
                raise
            break
    else:
        raise AssertionError('Bootstrap did not exit after synthetic input')

    _, status = os.waitpid(pid, 0)
    reaped = True
    assert os.waitstatus_to_exitcode(status) == 1
    assert synthetic not in output, 'Password input was echoed'
    expected = b'Password must be at least' if mode == 'mask' else b'The operation was aborted'
    assert expected in output, 'Did not exit through pre-connection validation or cancellation'
finally:
    os.close(fd)
    if not reaped:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        os.waitpid(pid, 0)
