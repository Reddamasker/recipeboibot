"""Run media imports in an isolated container of the running contour's exact image."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

CONTOURS = {"recipeboibot", "recipeboibot-test", "recipeboibot-max"}
ENV_KEYS = {"DATABASE_PATH", "BOT_PLATFORM", "AI_PROVIDER", "YANDEX_FOLDER_ID", "YANDEX_API_KEY",
            "YANDEX_TEXT_MODEL", "YANDEX_VISION_MODEL", "OPENAI_API_KEY", "OPENAI_TEXT_MODEL",
            "OPENAI_TRANSCRIBE_MODEL", "AI_MAX_INPUT_CHARS", "AI_MAX_DAILY_REQUESTS", "YTDLP_PATH", "FFMPEG_PATH", "FFPROBE_PATH",
            "NODE_EXTRA_CA_CERTS"}

def docker(*args, **kwargs):
    return subprocess.run(["docker", *args], check=True, **kwargs)

def prepare_lock(lock_dir):
    # Deployments may run with umask 077 or inherit an existing root-only directory.
    # Keep the same inode so workers already holding the lock stay synchronized.
    lock_dir.mkdir(mode=0o755, exist_ok=True)
    lock = lock_dir / "slot"
    if lock_dir.is_symlink() or lock.is_symlink() or (lock.exists() and not lock.is_file()):
        raise RuntimeError("Unexpected video lock path")
    if not lock.exists():
        lock.touch(exist_ok=False)
    lock.chmod(0o644)
    lock_dir.chmod(0o755)

# Run as the worker user. A busy slot is healthy, a missing or inaccessible one is not.
LOCK_PROBE = """flock -n -E 75 /var/lock/recipe-import/slot true || [ "$?" = 75 ] || exit 1"""

def ensure(name):
    if name not in CONTOURS:
        raise ValueError("Unknown contour")
    info = json.loads(docker("inspect", name, capture_output=True).stdout)[0]
    worker = name + "-media"
    lock_dir = Path("/var/lib/recipe-import-worker")
    prepare_lock(lock_dir)
    old = subprocess.run(["docker", "inspect", worker], capture_output=True)
    if old.returncode == 0:
        attrs = json.loads(old.stdout)[0]
        if attrs["Config"]["Labels"].get("recipe.import-worker") != name:
            raise RuntimeError("Unexpected container at worker name")
        docker("rm", "-f", worker, stdout=subprocess.DEVNULL)
    env = os.environ.copy()
    opts = []
    for item in info["Config"]["Env"]:
        key, value = item.split("=", 1)
        if key in ENV_KEYS:
            opts.extend(["-e", key])
            env[key] = value
    network = next(iter(info["NetworkSettings"]["Networks"]))
    health = LOCK_PROBE + """; exec node --input-type=module -e "import http from 'node:http';http.get({socketPath:process.env.DATABASE_PATH+'.video.sock',path:'/healthz',agent:false},r=>{r.resume();r.on('end',()=>process.exit(r.statusCode===200?0:1))}).on('error',()=>process.exit(1))" """
    docker("run", "-d", "--restart", "unless-stopped", "--name", worker, "--label", "recipe.import-worker="+name,
           "--network", network, "--volumes-from", name, "--mount", "type=bind,src="+str(lock_dir)+",dst=/var/lock/recipe-import,readonly",
           "--memory", "512m", "--memory-swap", "512m", "--cpus", "1", "--health-cmd", health,
           "--health-interval", "10s", "--health-timeout", "4s", "--health-start-period", "2s", "--health-retries", "3",
           *opts, info["Image"], "node", "src/video-worker-server.js", env=env, stdout=subprocess.DEVNULL)
    for _ in range(45):
        if docker("inspect", "--format", "{{.State.Health.Status}}", worker, capture_output=True, text=True).stdout.strip() == "healthy":
            docker("exec", name, "node", "-e", "require('fs').writeFileSync(process.env.DATABASE_PATH+'.video-worker','enabled')")
            print("Media worker ready for", name)
            return
        time.sleep(1)
    raise RuntimeError("Media worker readiness failed")

if __name__ == "__main__":
    ensure(sys.argv[1])
