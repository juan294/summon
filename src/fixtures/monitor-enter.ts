import { spawnSync } from "node:child_process";

/** Enter only after the real monitor child has drawn the requested project. Exit a refusal with Ctrl+C. */
export function monitorEnter(project: string, cli: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const drive = String.raw`
import os, pty, sys
project = os.fsencode(sys.argv[1])
screen = bytearray()
def enter(fd):
    chunk = os.read(fd, 65536)
    if project not in screen:
        screen.extend(chunk)
        if project in screen: os.write(fd, b"\r")
    elif b"Press any key" not in screen:
        screen.extend(chunk)
        if b"Press any key" in screen: os.write(fd, b"\x03")
    return chunk
sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[2:], master_read=enter)))
`;
  return spawnSync("python3", ["-c", drive, project, process.execPath, ...cli, "status"], {
    cwd, env: { ...env, SUMMON_NO_VISIBILITY: "1" }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000,
  });
}
