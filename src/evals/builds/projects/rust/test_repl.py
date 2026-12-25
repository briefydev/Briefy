"""The REPL on a terminal of its own: it prompts, and answers a line typed there."""
import os
import pty
import signal
import sys

signal.alarm(60)
pid, terminal = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], [sys.argv[1], "repl"])
said = b""
while not said.endswith(b"> "):
    said += os.read(terminal, 1024)
os.write(terminal, b"1 + 2 * 3\n")
while b"\n7\r\n" not in said:
    said += os.read(terminal, 1024)
os.write(terminal, b"\x04")
assert os.waitpid(pid, 0)[1] == 0
print("the REPL answered on its terminal")
