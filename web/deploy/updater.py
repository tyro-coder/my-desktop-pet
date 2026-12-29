#!/usr/bin/env python3
"""小宠 Animapet 宿主机更新服务。

由 systemd（animapet-updater.service）运行，只监听一个挂载进 app 容器的 Unix Socket，
通过后台「系统更新」页面触发 deploy/update.sh（git pull + 可选备份 + 重建重启容器）。
所有接口除 /health 外都需要 X-Updater-Token（由 deploy/install-updater.sh 自动生成并写入）。
"""
from __future__ import annotations

import hmac
import json
import os
import signal
import socketserver
import subprocess
import sys
import threading
import time
import uuid
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler
from pathlib import Path

REPO_DIR = Path(os.environ.get("UPDATER_REPO_DIR", Path(__file__).resolve().parent.parent)).resolve()
SOCKET_DIR = Path(os.environ.get("UPDATER_SOCKET_DIR", str(REPO_DIR / "run" / "updater"))).resolve()
SOCKET_NAME = os.environ.get("UPDATER_SOCKET_NAME", "updater.sock").strip() or "updater.sock"
SOCKET_PATH = SOCKET_DIR / SOCKET_NAME
TOKEN = os.environ.get("UPDATER_TOKEN", "").strip()
WITH_TLS = os.environ.get("UPDATER_WITH_TLS", "0").strip() == "1"
BACKUP_DIR = Path(os.environ.get("UPDATER_BACKUP_DIR", str(REPO_DIR / "backups"))).resolve()
LOG_FILE = BACKUP_DIR / "updater-last.log"
STATE_FILE = BACKUP_DIR / "updater-state.json"
LOG_TAIL_BYTES = 48 * 1024
GIT_TIMEOUT_SECONDS = 60


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def tail_text(path: Path, limit: int = LOG_TAIL_BYTES) -> str:
    try:
        with open(path, "rb") as handle:
            handle.seek(0, os.SEEK_END)
            size = handle.tell()
            handle.seek(max(0, size - limit))
            data = handle.read()
        return data.decode("utf-8", errors="replace")
    except FileNotFoundError:
        return ""
    except OSError as exc:
        return f"[读取日志失败] {exc}"


def git_env() -> dict[str, str]:
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    env.setdefault("LC_ALL", "C.UTF-8")
    return env


def run_git(args: list[str], timeout: int = 15) -> tuple[int, str, str]:
    try:
        proc = subprocess.run(
            ["git", *args],
            cwd=str(REPO_DIR),
            capture_output=True,
            text=True,
            timeout=timeout,
            env=git_env(),
        )
        return proc.returncode, proc.stdout.strip(), proc.stderr.strip()
    except FileNotFoundError:
        return 127, "", "未找到 git 命令"
    except subprocess.TimeoutExpired:
        return 124, "", "git 命令执行超时"


def first_line(text: str) -> str:
    return text.splitlines()[0].strip() if text.strip() else ""


def git_info() -> dict:
    info: dict = {
        "branch": None,
        "commit": None,
        "commitShort": None,
        "commitSubject": None,
        "commitDate": None,
        "upstream": None,
        "ahead": 0,
        "behind": 0,
        "dirty": False,
        "gitError": None,
    }
    code, out, err = run_git(["rev-parse", "--is-inside-work-tree"])
    if code != 0 or out != "true":
        info["gitError"] = first_line(err) or "当前目录不是 Git 仓库"
        return info

    code, out, _ = run_git(["rev-parse", "--abbrev-ref", "HEAD"])
    if code == 0:
        info["branch"] = out or None

    code, out, _ = run_git(["log", "-1", "--format=%H%x1f%s%x1f%cI"])
    if code == 0 and out:
        parts = out.split("\x1f")
        info["commit"] = parts[0] if len(parts) > 0 else None
        info["commitShort"] = parts[0][:7] if len(parts) > 0 and parts[0] else None
        info["commitSubject"] = parts[1] if len(parts) > 1 else None
        info["commitDate"] = parts[2] if len(parts) > 2 else None

    code, out, _ = run_git(["status", "--porcelain"])
    info["dirty"] = code == 0 and bool(out)

    code, out, _ = run_git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])
    if code == 0 and out:
        info["upstream"] = out
        code, out, _ = run_git(["rev-list", "--left-right", "--count", "HEAD...@{u}"])
        if code == 0 and out:
            parts = out.split()
            if len(parts) >= 2:
                try:
                    info["ahead"] = int(parts[0])
                    info["behind"] = int(parts[1])
                except ValueError:
                    pass
    return info


STATE_LOCK = threading.Lock()
UPDATE_LOCK = threading.Lock()
CURRENT_PROCESS: subprocess.Popen | None = None
STATE: dict = {
    "id": None,
    "status": "never",
    "startedAt": None,
    "finishedAt": None,
    "exitCode": None,
    "backup": True,
    "log": "",
}


def persist_state_locked() -> None:
    try:
        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        tmp = STATE_FILE.with_suffix(".json.tmp")
        with open(tmp, "w", encoding="utf-8") as handle:
            json.dump(STATE, handle, ensure_ascii=False, indent=2)
        os.replace(tmp, STATE_FILE)
        os.chmod(STATE_FILE, 0o600)
    except OSError as exc:
        log(f"[state] 写入状态文件失败：{exc}")


def load_state() -> None:
    global STATE
    try:
        raw = json.loads(STATE_FILE.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            merged = dict(STATE)
            merged.update({k: raw.get(k, merged[k]) for k in merged})
            STATE = merged
    except FileNotFoundError:
        return
    except (OSError, ValueError) as exc:
        log(f"[state] 读取状态文件失败：{exc}")
        return

    # 更新服务在上一次更新过程中被重启：标记为状态未知，避免永远显示运行中
    if STATE.get("status") == "running":
        STATE["status"] = "failed"
        STATE["finishedAt"] = now_iso()
        STATE["exitCode"] = None
        STATE["log"] = (STATE.get("log") or "") + "\n[updater] 更新服务曾中断，无法确认上一次更新结果，请查看日志或手动检查服务状态。"
        with STATE_LOCK:
            persist_state_locked()


def current_update_locked() -> dict:
    running = CURRENT_PROCESS is not None and CURRENT_PROCESS.poll() is None
    snapshot = {
        "id": STATE.get("id"),
        "status": "running" if running else STATE.get("status", "never"),
        "startedAt": STATE.get("startedAt"),
        "finishedAt": None if running else STATE.get("finishedAt"),
        "exitCode": None if running else STATE.get("exitCode"),
        "backup": STATE.get("backup", True),
        "log": tail_text(LOG_FILE) if LOG_FILE.exists() else (STATE.get("log") or ""),
        "logFile": str(LOG_FILE),
    }
    return snapshot


def status_payload() -> dict:
    with STATE_LOCK:
        update = current_update_locked()
    payload = {
        "installed": True,
        "repoDir": str(REPO_DIR),
        "withTls": WITH_TLS,
        "serverTime": now_iso(),
        "lastUpdate": update,
    }
    payload.update(git_info())
    return payload


def watch_update(proc: subprocess.Popen, update_id: str) -> None:
    exit_code = proc.wait()
    log_text = tail_text(LOG_FILE)
    with STATE_LOCK:
        if STATE.get("id") == update_id:
            STATE["status"] = "success" if exit_code == 0 else "failed"
            STATE["finishedAt"] = now_iso()
            STATE["exitCode"] = exit_code
            STATE["log"] = log_text
            persist_state_locked()
    log(f"[update] 任务 {update_id} 结束，exit={exit_code}")


def start_update(backup: bool) -> dict:
    global CURRENT_PROCESS, STATE
    with STATE_LOCK:
        if CURRENT_PROCESS is not None and CURRENT_PROCESS.poll() is None:
            raise RuntimeError("UPDATE_RUNNING")
        update_script = REPO_DIR / "deploy" / "update.sh"
        if not update_script.exists():
            raise FileNotFoundError(f"未找到更新脚本：{update_script}")
        if not (REPO_DIR / ".env.prod").exists():
            raise FileNotFoundError(f"未找到 {REPO_DIR / '.env.prod'}，请先完成生产环境配置")
        if not (REPO_DIR / "docker-compose.prod.yml").exists():
            raise FileNotFoundError("未找到 docker-compose.prod.yml")

        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        with open(LOG_FILE, "wb") as log_handle:
            log_handle.write(
                f"[updater] {now_iso()} 开始更新（备份：{'开启' if backup else '关闭'}，内置 Caddy：{'开启' if WITH_TLS else '关闭'}）\n".encode("utf-8")
            )
            log_handle.flush()
            env = git_env()
            env.update(
                {
                    "PULL_GIT": "1",
                    "BACKUP_BEFORE_UPDATE": "1" if backup else "0",
                    "WITH_TLS": "1" if WITH_TLS else "0",
                }
            )
            proc = subprocess.Popen(
                ["/bin/bash", str(update_script)],
                cwd=str(REPO_DIR),
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=log_handle,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )
        update_id = uuid.uuid4().hex[:12]
        STATE = {
            "id": update_id,
            "status": "running",
            "startedAt": now_iso(),
            "finishedAt": None,
            "exitCode": None,
            "backup": backup,
            "log": "",
        }
        CURRENT_PROCESS = proc
        persist_state_locked()
    log(f"[update] 已启动更新任务 {update_id}（pid={proc.pid}）")
    threading.Thread(target=watch_update, args=(proc, update_id), daemon=True).start()
    return status_payload()


def check_updates() -> dict:
    code, _out, err = run_git(["fetch", "--prune"], timeout=GIT_TIMEOUT_SECONDS)
    if code != 0:
        raise RuntimeError(first_line(err) or "git fetch 失败")
    payload = status_payload()
    commits: list[str] = []
    if payload.get("upstream") and payload.get("behind", 0) > 0:
        rc, out, _ = run_git(["log", "--oneline", "--decorate", "-n", "8", "HEAD..@{u}"])
        if rc == 0 and out:
            commits = out.splitlines()
    payload["checkedAt"] = now_iso()
    payload["remoteCommits"] = commits
    return payload


def log(message: str) -> None:
    print(f"[animapet-updater] {message}", file=sys.stderr, flush=True)


class UnixHTTPServer(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True
    allow_reuse_address = True


class UpdaterHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "AnimapetUpdater/1.0"

    def address_string(self) -> str:
        return "unix"

    def log_message(self, fmt: str, *args) -> None:
        log(fmt % args)

    def send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)
        self.close_connection = True

    def authorized(self) -> bool:
        supplied = self.headers.get("X-Updater-Token", "")
        return bool(TOKEN) and hmac.compare_digest(supplied, TOKEN)

    def require_auth(self) -> bool:
        if self.authorized():
            return True
        self.send_json(401, {"error": "更新服务鉴权失败", "code": "UNAUTHORIZED"})
        return False

    def read_json_body(self) -> dict:
        raw_length = self.headers.get("Content-Length", "0")
        try:
            length = int(raw_length)
        except ValueError:
            length = 0
        if length <= 0:
            return {}
        if length > 64 * 1024:
            raise ValueError("请求体过大")
        raw = self.rfile.read(length)
        if not raw:
            return {}
        data = json.loads(raw.decode("utf-8"))
        return data if isinstance(data, dict) else {}

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        try:
            if path == "/health":
                self.send_json(200, {"ok": True, "service": "animapet-updater"})
                return
            if path == "/status":
                if not self.require_auth():
                    return
                self.send_json(200, status_payload())
                return
            self.send_json(404, {"error": "接口不存在", "code": "NOT_FOUND"})
        except Exception as exc:  # noqa: BLE001
            log(f"[http] GET {path} 处理异常：{exc!r}")
            self.send_json(500, {"error": "更新服务内部错误", "code": "UPDATER_INTERNAL"})

    def do_POST(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        try:
            if not self.require_auth():
                return
            if path == "/check":
                try:
                    payload = check_updates()
                except RuntimeError as exc:
                    self.send_json(502, {"error": str(exc), "code": "GIT_FETCH_FAILED"})
                    return
                self.send_json(200, payload)
                return
            if path == "/update":
                try:
                    body = self.read_json_body()
                except (ValueError, json.JSONDecodeError) as exc:
                    self.send_json(400, {"error": f"请求格式不正确：{exc}", "code": "BAD_REQUEST"})
                    return
                backup = body.get("backup", True)
                if not isinstance(backup, bool):
                    self.send_json(400, {"error": "backup 参数需为布尔值", "code": "BAD_REQUEST"})
                    return
                try:
                    payload = start_update(backup)
                except RuntimeError as exc:
                    if str(exc) == "UPDATE_RUNNING":
                        self.send_json(409, {"error": "已有更新任务正在进行，请稍候", "code": "UPDATE_RUNNING"})
                        return
                    raise
                except (FileNotFoundError, OSError) as exc:
                    self.send_json(409, {"error": str(exc), "code": "UPDATE_PREPARE_FAILED"})
                    return
                self.send_json(202, payload)
                return
            self.send_json(404, {"error": "接口不存在", "code": "NOT_FOUND"})
        except Exception as exc:  # noqa: BLE001
            log(f"[http] POST {path} 处理异常：{exc!r}")
            self.send_json(500, {"error": "更新服务内部错误", "code": "UPDATER_INTERNAL"})


def main() -> None:
    if not TOKEN:
        log("缺少 UPDATER_TOKEN，拒绝启动。请重新执行 ./deploy/install-updater.sh")
        sys.exit(1)
    if not REPO_DIR.exists():
        log(f"仓库目录不存在：{REPO_DIR}")
        sys.exit(1)

    load_state()
    SOCKET_DIR.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(SOCKET_DIR, 0o755)
    except OSError:
        pass
    if SOCKET_PATH.exists() or SOCKET_PATH.is_socket():
        try:
            SOCKET_PATH.unlink()
        except OSError as exc:
            log(f"无法清理旧 Socket {SOCKET_PATH}：{exc}")
            sys.exit(1)

    server = UnixHTTPServer(str(SOCKET_PATH), UpdaterHandler)
    os.chmod(SOCKET_PATH, 0o666)
    log(f"更新服务已启动：socket={SOCKET_PATH} repo={REPO_DIR} withTls={WITH_TLS}")

    def handle_signal(_signum: int, _frame: object) -> None:
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    try:
        server.serve_forever(poll_interval=0.5)
    finally:
        server.server_close()
        try:
            SOCKET_PATH.unlink()
        except OSError:
            pass
        log("更新服务已停止")


if __name__ == "__main__":
    main()
