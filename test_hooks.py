"""python test_hooks.py  - hook install/routing and stale progress, on throwaway repos."""
import json, os, subprocess, sys, tempfile

tmp = tempfile.mkdtemp()
os.environ["LOCALAPPDATA"] = tmp  # before importing: every data folder lands here
import tracker as t

root = os.path.join(tmp, "src")
repo = os.path.join(root, "r")
os.makedirs(repo)
subprocess.run(["git", "init", "-q", repo], check=True)
for name, cfg in (("a", {"root": root}), ("b", {"root": root}), ("other", {"root": tmp + "x"}),
                  ("filtered", {"root": root, "remote_filter": "github.com/nobody/"})):
    os.makedirs(os.path.join(t._WS_ROOT, name))
    with open(os.path.join(t._WS_ROOT, name, "config.json"), "w") as f:
        json.dump(cfg, f)

# install: an old line of ours is repointed, a foreign hook survives, twice is a no-op
hooks = os.path.join(repo, ".git", "hooks")
os.makedirs(hooks, exist_ok=True)
with open(os.path.join(hooks, "post-commit"), "w", newline="\n") as f:
    f.write('#!/bin/sh\necho mine\n# work-tracker: old\n"C:/old/py.exe" "C:/old/tracker.py" hook >/dev/null 2>&1 || true\n')
t.discover_repos = lambda: [{"path": repo, "repo": "r"}]
assert t.install_hooks()[0] == 3
text = open(os.path.join(hooks, "post-commit")).read()
assert "echo mine" in text and "C:/old" not in text and "--data" not in text, text
assert t.install_hooks()[0] == 0

# routing: one commit reaches every workspace that tracks the repo, and only those
spawned = []
real_popen = t.subprocess.Popen
class Popen(real_popen):
    def __init__(self, a, *x, **k):
        if "worker" in a:
            spawned.append(a)
            a = [sys.executable, "-c", ""]
        super().__init__(a, *x, **k)
t.subprocess.Popen = Popen
os.chdir(repo)
t.hook()
os.chdir(tmp)
queued = sorted(n for n in t.list_workspaces() if os.path.exists(os.path.join(t._WS_ROOT, n, "queue.jsonl")))
assert queued == ["a", "b"] and len(spawned) == 2, (queued, spawned)

# a leftover "scanning" with nobody running reads as idle
t.PROGRESS = os.path.join(tmp, "p.json")
t.LOCK = os.path.join(tmp, "none.lock")
t._worker_alive.__defaults__ = (t.LOCK,)
with open(t.PROGRESS, "w") as f:
    json.dump({"state": "scanning"}, f)
assert t.read_progress()["state"] == "idle"

# summaries: chatter and old 800-char cuts are redone; new ones end on a sentence
assert t._bad_summary("The user wants a paragraph.") and t._bad_summary("x" * 800)
assert not t._bad_summary("Added stock transfer entry types.")
assert not t._bad_summary("Added permission restrictions to the report pages.")
assert t._needs_summary({"summary": "I wasn’t able to inspect it.", "shas": ["a"]}, ["a"])
assert t._clip("One sentence here. " * 100, 300).endswith("here.")

# HTTP provider: request shape, reply parsing, and the key stays put
import http.server, threading
seen = {}
class Fake(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        seen.update(path=self.path, auth=self.headers.get("Authorization"),
                    body=json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        if seen["path"].startswith("/moved"):
            self.send_response(302); self.send_header("Location", "/v1/elsewhere"); self.end_headers(); return
        out = json.dumps({"choices": [{"message": {"content": "<think>hmm</think> Done."}}]}).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(out))); self.end_headers()
        self.wfile.write(out)
    def log_message(self, *a):
        pass
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fake)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = "http://127.0.0.1:%d/v1" % srv.server_port
cfg = {"agent": "api"}
t.set_api(cfg, base, "m1", "secret-key")
assert t.call_api(cfg, "hi") == "Done."
assert seen["path"] == "/v1/chat/completions" and seen["auth"] == "Bearer secret-key", seen
assert seen["body"] == {"model": "m1", "messages": [{"role": "user", "content": "hi"}]}, seen
try:
    t.call_api(dict(cfg, api_url=base.replace("/v1", "/moved")), "hi")
    raise AssertionError("followed a redirect")
except RuntimeError as e:
    assert "secret-key" not in str(e)
t.load_config = lambda: dict(cfg)
assert "api_key" not in t.public_config() and t.public_config()["has_key"]
t.set_api(cfg, "https://other.example/v1")
assert "api_key" not in cfg
assert "config.json" not in open(t.__file__, encoding="utf-8").read().split("STATIC_OK = {")[1].split("}")[0]
srv.shutdown()

# environments: a merged commit and a cherry-picked one both count as "reached"
e = os.path.join(tmp, "envs")
def g(*a):
    return subprocess.run(["git", "-C", e, "-c", "user.name=t", "-c", "user.email=t@t", *a],
                          check=True, capture_output=True, text=True).stdout.strip()
def commit(name):
    open(os.path.join(e, name), "w").write(name)
    g("add", name); g("commit", "-qm", name)
    return g("rev-parse", "HEAD")
subprocess.run(["git", "init", "-q", "-b", "production", e], check=True)
commit("base"); g("branch", "development"); g("branch", "uat")
g("checkout", "-qb", "feature"); merged = commit("one"); picked = commit("two"); commit("three")
g("checkout", "-q", "development"); g("merge", "-q", "--no-ff", "-m", "m", merged)
g("checkout", "-q", "uat"); commit("other"); g("cherry-pick", picked)
t.load_config = lambda: {"source": "local", "base_branch": "auto", "env_branches": "development,uat,nope"}
rec = t.scan_repo({"path": e, "repo": "envs"})
on = {i["subject"]: i["on"] for i in rec["items"] if "feature" in i["branches"]}
assert rec["envs"] == ["development", "uat"], rec
assert on == {"one": ["development"], "two": ["uat"], "three": []}, on

# a cherry-pick changed while resolving a conflict still counts
g("cherry-pick", "-n", on_sha := g("rev-parse", "feature"))
open(os.path.join(e, "three"), "w").write("three, resolved differently"); g("add", "three"); g("commit", "-qC", on_sha)
rec = t.scan_repo({"path": e, "repo": "envs"})
assert [i["on"] for i in rec["items"] if i["subject"] == "three" and "feature" in i["branches"]] == [["uat"]], rec["items"]

# an unchanged repo reuses the previous lists; any ref or setting change rescans
info = {"path": e, "repo": "envs"}
first = t.scan_repo(info)
assert t.scan_repo(info, prev=first)["items"] is first["items"]
g("branch", "extra", "feature")
second = t.scan_repo(info, prev=first)
assert second["items"] is not first["items"] and second["scan_key"] != first["scan_key"]
t.load_config = lambda: {"source": "local", "base_branch": "auto", "env_branches": "uat"}
assert t.scan_repo(info, prev=second)["envs"] == ["uat"]
real_git = t.git
def slow(repo, *a, **k):
    if "--cherry-pick" in a:
        raise subprocess.TimeoutExpired("git", 1)
    return real_git(repo, *a, **k)
t.git = slow
assert "scan_key" not in t.scan_repo(info)  # a fallback result is never cached
t.git = real_git

# a custom environment name is long-lived too, not one more feature branch
os.makedirs(os.path.join(tmp, "custom"))
with open(os.path.join(tmp, "custom", "config.json"), "w") as f:
    json.dump({"env_branches": "qa", "ignore_branches": "release"}, f)
names = subprocess.run([sys.executable, "-c", "import sys; sys.argv += ['--data', sys.argv.pop()]; import tracker; print(tracker.BASE_BRANCHES)",
                        os.path.join(tmp, "custom")], capture_output=True, text=True, check=True,
                       cwd=os.path.dirname(os.path.abspath(__file__))).stdout
assert "'qa'" in names and "'release'" in names, names

# self-update: a bad checksum is refused; a good one is swapped in only on apply
import hashlib, pathlib
exe, new = pathlib.Path(tmp, "WorkTracker.exe"), pathlib.Path(tmp, "release.bin")
exe.write_bytes(b"old"); new.write_bytes(b"new")
u = {"newer": True, "can_install": True, "asset": {"browser_download_url": new.as_uri(), "digest": "sha256:bad"}}
t.check_update, sys.executable = lambda: u, str(exe)
try:
    t.download_update()
    raise AssertionError("bad checksum accepted")
except ValueError:
    pass
u["asset"]["digest"] = "sha256:" + hashlib.sha256(b"new").hexdigest()
assert t.download_update() and exe.read_bytes() == b"old"
t.apply_update()
assert exe.read_bytes() == b"new" and t._ver("v1.10.0") > t._ver("1.9.9")
print("OK")
