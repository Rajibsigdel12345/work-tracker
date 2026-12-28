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
assert rec["envs"] == ["development", "uat", "production"], rec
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
assert t.scan_repo(info, prev=second)["envs"] == ["uat", "production"]

# a branch already on the base branch is reported for each environment that never got it
t.load_config = lambda: {"source": "remote", "base_branch": "auto", "env_branches": "development,uat"}
g("remote", "add", "origin", "nowhere")
for ref, at in (("production", "feature"), ("shipped", "feature"), ("development", "development"), ("uat", "feature")):
    g("update-ref", f"refs/remotes/origin/{ref}", g("rev-parse", at))
rec = t.scan_repo(info)
assert rec["base"] == "production" and rec["behind"] == {"shipped": ["development"]}, rec
real_git = t.git
def slow(repo, *a, **k):
    if "--cherry-pick" in a:
        raise subprocess.TimeoutExpired("git", 1)
    return real_git(repo, *a, **k)
t.git = slow
assert "scan_key" not in t.scan_repo(info)  # a fallback result is never cached
t.git = real_git

# several base branches: work is pending until it is on all of them
t.load_config = lambda: {"source": "remote", "base_branch": "production, live,absent", "env_branches": "uat,live"}
g("checkout", "-q", "production"); g("branch", "live"); g("branch", "half"); g("branch", "both")
g("checkout", "-q", "half"); half = commit("half"); g("checkout", "-q", "both"); commit("both")
for b, srcs in (("production", ("half", "both")), ("live", ("both",))):
    g("checkout", "-q", b)
    for s in srcs:
        g("merge", "-q", "--no-ff", "-m", "m", s)
for ref in ("production", "live", "half", "both"):
    g("update-ref", f"refs/remotes/origin/{ref}", g("rev-parse", ref))
rec = t.scan_repo(info)
assert rec["bases"] == ["production", "live"] and rec["envs"] == ["uat", "production", "live"], rec
assert [i["on"] for i in rec["items"] if i["subject"] == "half"] == [["production"]], rec["items"]
assert not [i for i in rec["items"] if i["subject"] == "both"], rec["items"]
assert "both" in rec["merged_branches"] and "half" not in rec["merged_branches"], rec
g("checkout", "-q", "live"); g("cherry-pick", "-n", half)
open(os.path.join(e, "half"), "w").write("resolved differently"); g("add", "half"); g("commit", "-qC", half)
g("update-ref", "refs/remotes/origin/live", g("rev-parse", "live"))
assert not [i for i in t.scan_repo(info)["items"] if i["subject"] == "half"]
assert t.merge_targets(e) == (["uat", "live", "production"], ["production", "live"])

# merging: git merges in a throwaway worktree, the AI only fills in conflict blocks
import re, time
origin, m = os.path.join(tmp, "origin.git"), os.path.join(tmp, "m")
def g(*a):
    return subprocess.run(["git", "-C", m, *a], check=True, capture_output=True, text=True).stdout.strip()
def put(name, text, msg):
    with open(os.path.join(m, name), "w", newline="") as f:
        f.write(text)
    g("add", "-A"); g("commit", "-qm", msg)
subprocess.run(["git", "init", "-q", "--bare", "-b", "production", origin], check=True)
subprocess.run(["git", "init", "-q", "-b", "production", m], check=True)
for k, v in (("user.name", "t"), ("user.email", "t@t"), ("core.autocrlf", "false")):
    g("config", k, v)
g("remote", "add", "origin", origin)
put("a.py", "import os\r\n# =======\r\n", "base")
put("gone.txt", "x\n", "more")
g("branch", "development"); g("branch", "uat")
g("checkout", "-qb", "feat"); put("a.py", "import os\r\nimport json\r\n# =======\r\n", "add json")
g("checkout", "-qb", "clean", "production"); put("new.txt", "n\n", "new file")
g("checkout", "-qb", "deleter", "production"); g("rm", "-q", "gone.txt"); g("commit", "-qm", "del")
for b in ("development", "uat"):
    g("checkout", "-q", b); put("a.py", "import os\r\nimport re\r\n# =======\r\n", "add re")
    put("gone.txt", "changed\n", "edit")
g("push", "-q", "origin", "--all")
g("checkout", "-q", "production")
with open(t.STATUS, "w") as f:
    json.dump({"repos": [{"name": "m", "path": m}]}, f)
mcfg = {"source": "remote", "base_branch": "auto", "env_branches": "development,uat", "agent": "api",
        "merge_ai": True, "merge_review": "always"}
t.load_config = lambda: dict(mcfg)
real_queue, t._queue = t._queue, lambda *a: None
prompts, answer, sure = [], ["import re\nimport json\n"], ["yes"]
def fake_api(cfg, prompt, timeout=0):
    prompts.append(prompt)
    tok = re.search(r"(@@\w{8})BEGIN", prompt).group(1)
    return f"SURE: {sure[0]}\nWHY: keeps both imports\n{tok}BEGIN\n{answer[0]}{tok}END"
real_api, t.call_api = t.call_api, fake_api
def job():
    return list(t.MERGES.values())[-1]
def settle():
    for _ in range(600):
        if job()["state"] not in ("queued", "working", "pushing"):
            return t.public_merge(job()["id"])
        time.sleep(0.1)
    raise AssertionError("merge hung")
def merge(source, target):
    err = t.start_merge({"repo": "m", "source": source, "target": target})
    assert not err, err
    return settle()
def remote(ref):
    return subprocess.run(["git", "-C", origin, "rev-parse", ref], check=True, capture_output=True, text=True).stdout.strip()
def approve(j, texts):
    return t.approve_merge({"id": j["id"], "texts": texts})

# long-lived branches never merge into each other, and only known targets are accepted
assert "long-lived" in t.start_merge({"repo": "m", "source": "development", "target": "uat"})
assert "long-lived" in t.start_merge({"repo": "m", "source": "uat", "target": "production"})
assert "not one of" in t.start_merge({"repo": "m", "source": "feat", "target": "clean"})

# review: nothing is pushed until approval, and approval pushes the reviewed text
before = remote("development")
j = merge("feat", "development")
assert j["state"] == "review" and remote("development") == before, j
h = j["files"][0]["hunks"][0]
assert (h["ours"], h["theirs"], h["by"], h["warnings"]) == ("import re\n", "import json\n", "ai", []), h
assert "already in the list" in t.start_merge({"repo": "m", "source": "feat", "target": "development"})
assert "unresolved" in approve(j, [[None]]) and "markers" in approve(j, [["<<<<<<< x\n"]])
assert "does not parse" in approve(j, [["import (\n"]]) and approve({"id": "x"}, [["a"]])
assert not approve(j, [["import json\nimport re"]])
j = settle()
assert j["state"] == "done", j
shown = subprocess.run(["git", "-C", origin, "show", "development:a.py"], capture_output=True).stdout
assert shown == b"import os\r\nimport json\r\nimport re\r\n# =======\r\n", shown
assert remote("development^1") == before and remote("development^2") == remote("feat")
assert not os.path.exists(job()["_wt"]) and g("status", "--porcelain") == "" and g("branch", "--show-current") == "production"

# the same conflict on the next environment reuses the approved text; "risky" lets it through
mcfg["merge_review"] = "risky"; n = len(prompts)
j = merge("feat", "uat")
assert j["state"] == "done" and len(prompts) == n and j["files"][0]["hunks"][0]["by"] == "saved", j
assert "already in" in merge("feat", "uat")["error"]

# the base branch always asks, even for a clean merge; cancelling pushes nothing
before = remote("production")
j = merge("clean", "production")
assert j["state"] == "review" and not j["files"] and "new.txt" in j["stat"], j
t.cancel_merge({"id": job()["id"]})
assert job()["state"] == "failed" and remote("production") == before and not os.path.exists(job()["_wt"])

# ... unless the user allowed it: a clean merge then goes in one step, "always" still asks
mcfg["merge_base_auto"] = True
mcfg["merge_review"] = "always"
assert merge("clean", "production")["state"] == "review"
t.cancel_merge({"id": job()["id"]}); mcfg["merge_review"] = "conflicts"
assert merge("clean", "production")["state"] == "done" and remote("production^1") == before
subprocess.run(["git", "-C", origin, "update-ref", "refs/heads/production", before], check=True)
mcfg.update(merge_base_auto=False, merge_review="risky")

# delete/modify is left to a person
assert "gone.txt" in merge("deleter", "uat")["error"]

# "risky" still stops for a dropped change, an unusable answer, or AI switched off
def fresh():
    if os.path.exists(t._RESOLUTIONS):
        os.remove(t._RESOLUTIONS)
    subprocess.run(["git", "-C", origin, "update-ref", "refs/heads/uat", g("rev-parse", "uat")], check=True)
for ans, ai in (("import re\n", True), ("<<<<<<< x\n", True), ("import re\nimport json\n", False)):
    fresh(); answer[0], mcfg["merge_ai"] = ans, ai
    j = merge("feat", "uat"); h = j["files"][0]["hunks"][0]
    assert j["state"] == "review" and (h["warnings"] or h["text"] is None), (ans, ai, j)
    t.cancel_merge({"id": job()["id"]})

# unsure with no text means undecided, not "delete both sides"
fresh(); mcfg["merge_ai"], answer[0], sure[0] = True, "", "no"
assert merge("feat", "uat")["files"][0]["hunks"][0]["text"] is None
t.cancel_merge({"id": job()["id"]}); answer[0], sure[0] = "import re\nimport json\n", "yes"

# the code editor: unresolved blocks get standard markers, and only a finished file is taken back
fresh(); mcfg.update(merge_ai=False)
opened = []
t._open_editor = opened.append
j = merge("feat", "uat"); ref = {"id": j["id"], "file": 0, "texts": [[None]]}
assert j["files"][0]["hunks"][0]["line"] == 2 and j["files"][0]["hunks"][0]["before"] == "import os", j
assert not t.edit_merge(ref, False)
s = open(opened[0], newline="").read()
assert s == "import os\r\n<<<<<<< uat (current)\r\nimport re\r\n=======\r\nimport json\r\n>>>>>>> feat (incoming)\r\n# =======\r\n", s
assert "markers" in t.edit_merge(ref, True) and "match" in t.edit_merge(dict(ref, file=5), True)
with open(opened[0], "w", newline="", encoding="utf-8") as f:  # a BOM and no last newline, as some tools save
    f.write(chr(0xFEFF) + "import os\r\nimport json, re\r\n# =======")
assert not t.edit_merge(ref, True)
h = t.public_merge(job()["id"])["files"][0]["hunks"][0]
assert (h["text"], h["by"]) == ("import json, re\n", "you"), h
t.cancel_merge({"id": job()["id"]})

# someone pushed during the review: refused, never forced over
fresh(); mcfg.update(merge_ai=True, merge_review="always")
j = merge("feat", "uat")
other = remote("development")
subprocess.run(["git", "-C", origin, "update-ref", "refs/heads/uat", other], check=True)
assert not approve(j, [["import re\nimport json\n"]])
assert settle()["state"] == "failed" and remote("uat") == other

# commit hooks: a reformatting hook is retried; a real complaint goes to the AI, and its fix to the review
def hook_branch(name, text):
    g("checkout", "-qb", name, "production"); put("hook.txt", text, name)
    g("push", "-q", "origin", name); g("checkout", "-q", "production")
def pushed(name="uat:hook.txt"):
    return subprocess.run(["git", "-C", origin, "show", name], capture_output=True, text=True).stdout
hook_branch("raw", "raw\n"); hook_branch("bad", "raw\nbad\nend\n")
pre = os.path.join(m, ".git", "hooks", "pre-commit")
os.makedirs(os.path.dirname(pre), exist_ok=True)
with open(pre, "w", newline="\n") as f:
    f.write('#!/bin/sh\n[ -f hook.txt ] || exit 0\n'
            'if grep -q raw hook.txt; then sed "s/raw/neat/" hook.txt > .tmp-hook; cat .tmp-hook > hook.txt; rm .tmp-hook; exit 1; fi\n'
            'if grep -q bad hook.txt; then echo "hook.txt:2:1: E1 bad line"; exit 1; fi\n')
os.chmod(pre, 0o755)
fresh(); mcfg.update(merge_ai=False)
j = merge("raw", "uat")
with open(os.path.join(job()["_wt"], "gone.txt"), "w") as f:
    f.write("stray edit")
assert not approve(j, [])
j = settle()
assert j["state"] == "done" and j["hooked"] == ["hook.txt"] and pushed() == "neat\n", j
assert pushed("uat:gone.txt") == "changed\n"  # the retry stages the hook's edits, not stray ones
fresh(); before = remote("uat")
assert not approve(merge("bad", "uat"), [])
j = settle()
assert j["state"] == "failed" and "E1 bad line" in j["error"] and remote("uat") == before, j
def fix_api(cfg, prompt, timeout=0):
    tok = re.search(r"(@@\w{8})OLD", prompt).group(1)
    assert "E1 bad line" in prompt and "neat\nbad" in prompt, prompt
    return f"SURE: yes\n{tok}OLD\nbad\n{tok}NEW\n{fix[0]}\n{tok}END"
t.call_api, fix = fix_api, ["good"]
mcfg.update(merge_ai=True, merge_review="always")
assert not approve(merge("bad", "uat"), [])
j = settle()
assert j["state"] == "review" and "\n-bad\n+good\n" in j["fix"] and "-raw" not in j["fix"] and remote("uat") == before, j
assert not approve(j, []) and settle()["state"] == "done" and pushed() == "neat\ngood\nend\n"
for text, state in (("good", "done"), ("good  # noqa", "review"), ("bad again", "failed")):
    fresh(); fix[0] = text; mcfg["merge_review"] = "risky"
    j = merge("bad", "uat")
    assert j["state"] == state, (text, j)
    t.cancel_merge({"id": job()["id"]})
fresh()  # a CLI agent: its edits to other files are dropped
hcli = "import sys; sys.stdin.read(); s = open('hook.txt').read(); open('hook.txt', 'w', newline='').write(s.replace('bad', 'good')); open('gone.txt', 'w').write('oops'); print('DONE')"
mcfg.update(agent="fake", custom_agents={"fake": {"argv": ["x"], "edit_argv": [sys.executable, "-c", hcli], "stdin": True}})
j = merge("bad", "uat")
assert j["state"] == "done" and pushed() == "neat\ngood\nend\n" and pushed("uat:gone.txt") == "changed\n", j
os.remove(pre); mcfg.update(agent="api", merge_review="always"); t.call_api = fake_api

# pre-commit is installed, but the merged branches have no config for it: nothing to check, so no block
fresh(); mcfg["merge_review"] = "conflicts"
with open(pre, "w", newline="\n") as f:
    f.write('#!/bin/sh\n[ "$PRE_COMMIT_ALLOW_NO_CONFIG" = 1 ] || { echo "No .pre-commit-config.yaml file was found"; exit 1; }\n')
os.chmod(pre, 0o755)
j = merge("clean", "uat")
assert j["state"] == "done", j
# ... unless another long-lived branch has one: it is used for the check, but never committed
fresh(); envs, mcfg["env_branches"] = mcfg["env_branches"], "development,uat"
blob = subprocess.run(["git", "-C", m, "hash-object", "-w", "--stdin"], input=b"repos: []\n", capture_output=True, check=True).stdout.decode().strip()
tree = subprocess.run(["git", "-C", m, "mktree"], input=f"100644 blob {blob}\t.flake8\n100644 blob {blob}\t.pre-commit-config.yaml\n".encode(),
                      capture_output=True, check=True).stdout.decode().strip()
g("update-ref", "refs/remotes/origin/development", g("commit-tree", tree, "-m", "config"))
with open(pre, "w", newline="\n") as f:
    f.write('#!/bin/sh\ngrep -q "repos: " .pre-commit-config.yaml && test -f .flake8\n')
j = merge("clean", "uat")
assert j["state"] == "done", j
assert not subprocess.run(["git", "-C", origin, "ls-tree", "--name-only", "uat", ".pre-commit-config.yaml", ".flake8"],
                          capture_output=True, check=True).stdout
g("update-ref", "-d", "refs/remotes/origin/development"); mcfg["env_branches"] = envs
os.remove(pre); mcfg["merge_review"] = "always"

# several services at once: one merge per service, a limit over all, approved pushes first
import shutil, threading
m2, origin2 = os.path.join(tmp, "m2"), os.path.join(tmp, "origin2.git")
fresh(); shutil.copytree(m, m2); shutil.copytree(origin, origin2)
subprocess.run(["git", "-C", m2, "remote", "set-url", "origin", origin2], check=True)
with open(t.STATUS, "w") as f:
    json.dump({"repos": [{"name": "m", "path": m}, {"name": "m2", "path": m2}]}, f)
gate = threading.Event(); gate.set()
t.call_api = lambda *a: gate.wait(60) and fake_api(*a)
answer[0] = "import re\nimport json\n"
def add(repo, source):
    assert not t.start_merge({"repo": repo, "source": source, "target": "uat"})
    return job()
def reach(j, state):
    for _ in range(600):
        if j["state"] == state:
            return
        time.sleep(0.1)
    raise AssertionError((state, j))
mcfg["merge_parallel"] = 1
a = add("m", "feat"); reach(a, "review")
gate.clear()
b, c = add("m", "clean"), add("m2", "feat")
assert c["state"] == "working"  # a review uses no slot
assert b["state"] == "queued" and "this service" in b["detail"], b
assert not approve(a, [["import re\nimport json\n"]]) and a["state"] == "queued" and "at a time" in a["detail"], a
t.cancel_merge({"id": b["id"]})
assert b["state"] == "failed" and os.path.exists(a["_wt"])  # a waiting merge does not own the worktree
b = add("m", "clean")
gate.set(); reach(a, "done"); reach(c, "review"); reach(b, "review")
assert "import json" in pushed("uat:a.py")
t.cancel_merge({"id": b["id"]}); t.cancel_merge({"id": c["id"]}); t.cancel_merge({"id": "nope"}); t.cancel_merge({"id": []})
fresh(); gate.clear(); mcfg["merge_parallel"] = 2
a, c = add("m", "feat"), add("m2", "feat")
assert a["state"] == c["state"] == "working" and t._merging() and len(t.public_merges()["jobs"]) >= 2
gate.set(); reach(a, "review"); reach(c, "review")
assert not t._merging()
for x in (a, c):
    t.cancel_merge({"id": x["id"]})
t.call_api = fake_api

# a CLI agent edits the files itself; edits outside the conflict or in other files are shown, not hidden
cli = os.path.join(tmp, "cli.py")
with open(cli, "w") as f:
    f.write('''import re, sys
sys.stdin.read()
s = open("a.py", newline="").read()
s = re.sub(r"(?ms)^<{37}.*?^>{37}[^\\n]*\\n", "import re\\r\\nimport json\\r\\n", s)
if sys.argv[1] == "wild":
    s += "extra = 1\\r\\n"; open("gone.txt", "w").write("oops")
open("a.py", "w", newline="").write(s)
print("DONE")
''')
for how in ("tidy", "wild"):
    fresh()
    mcfg.update(agent="fake", custom_agents={"fake": {"argv": ["x"], "edit_argv": [sys.executable, cli, how], "stdin": True}})
    j = merge("feat", "uat"); h = j["files"][0]["hunks"][0]
    assert j["state"] == "review" and h["by"] == "ai", j
    if how == "tidy":
        assert h["text"] == "import re\nimport json\n" and h["sure"] and not h["warnings"] and "note" not in j, j
    else:
        assert "extra = 1" in h["text"] and not h["sure"] and h["warnings"] and "gone.txt" in j["note"], j
    t.cancel_merge({"id": job()["id"]})
# a timeout ends the agent's children too (on Windows the agent is behind a .cmd shim)
nap = "import subprocess, sys, time; subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)']); time.sleep(60)"
mcfg["custom_agents"] = {"fake": {"argv": [sys.executable, "-c", nap], "stdin": True}}
began = time.time()
assert t.run_agent("x", tmp, timeout=2) == "" and time.time() - began < 20
assert t._edit_argv(t.AGENTS["claude"])[4] == "Read,Edit,Grep,Glob" and "workspace-write" in t._edit_argv(t.AGENTS["codex"])
assert "" in t.AGENTS["claude"]["argv"] and "read-only" in t.AGENTS["codex"]["argv"]  # summaries stay tool-less
t._queue, t.call_api = real_queue, real_api

# cleanup: only branches on every base branch, and only as they were when listed
mcfg.update(base_branch="production,live", env_branches="uat"); t._queue = lambda *a: None
g("config", "core.hooksPath", "none")  # the hooks of the tests above
g("fetch", "-q", "--prune", "origin"); g("checkout", "-q", "--detach", "origin/production")
def feat(name, *into):
    g("checkout", "-qB", name, "origin/production"); put(name + ".new", "x\n", name)
    tip = g("rev-parse", "HEAD"); g("push", "-qf", "origin", name)
    for b in into:
        g("checkout", "-q", "--detach", f"origin/{b}"); g("merge", "-q", "--no-ff", "-m", "m", tip)
        g("push", "-q", "origin", f"HEAD:refs/heads/{b}")
    return tip
g("push", "-q", "origin", "origin/production:refs/heads/live"); g("fetch", "-q", "origin")
gone, moved = feat("gone", "live", "production"), feat("moved", "live", "production")
feat("used", "live", "production"); feat("onlyprod", "production"); g("checkout", "-q", "used")
bases, found = t._prunable(m)
found = {b["branch"]: b for b in found}
assert bases == ["production", "live"] and {"gone", "moved", "used"} <= set(found), found
assert not {"onlyprod", "production", "live", "uat", "development"} & set(found), found
assert found["gone"]["sha"] == found["gone"]["local"] == gone and found["gone"]["late"] == ["uat"] and not found["gone"]["empty"]
assert found["used"]["local"] == ""  # checked out: the local copy is left alone
want = [{"repo": "m", **{k: found[b][k] for k in ("branch", "sha", "local")}} for b in ("gone", "moved")]
want += [{"repo": "m", "branch": b, "sha": g("rev-parse", b), "local": g("rev-parse", b)} for b in ("onlyprod", "production")]
mcfg["base_branch"] = "production,live,absent"; assert t._prunable(m) == ([], [])  # not on all of them
mcfg["base_branch"] = "production,live"
other = os.path.join(tmp, "other")  # a teammate pushes to "moved" after the list was made
subprocess.run(["git", "clone", "-q", "-b", "moved", origin, other], check=True, capture_output=True)
subprocess.run(["git", "-C", other, "-c", "user.name=o", "-c", "user.email=o@o", "commit", "-q", "--allow-empty", "-m", "more"], check=True)
subprocess.run(["git", "-C", other, "push", "-q", "origin", "moved"], check=True, capture_output=True)
res = {r["branch"]: r["error"] for r in t.prune({"items": want})}
assert res["gone"] == "" and all("not deleted" in res[b] for b in ("moved", "onlyprod", "production")), res
left = g("ls-remote", "--heads", "origin")
assert "refs/heads/gone" not in left and all(f"refs/heads/{b}" in left for b in ("moved", "onlyprod", "production", "live"))
assert "gone" not in g("branch", "--format=%(refname:short)").split() and gone in open(t._DELETED_LOG).read()
# a push that lands between our fetch and our delete is refused by the server
now = {b["branch"]: b for b in t._prunable(m)[1]}["used"]
real_must = t._must
def late_push(repo, *a, **k):
    out = real_must(repo, *a, **k)
    if a[0] == "fetch":
        subprocess.run(["git", "-C", origin, "update-ref", "refs/heads/used", moved], check=True)
    return out
t._must = late_push
res = t.prune({"items": [{"repo": "m", "branch": "used", "sha": now["sha"], "local": ""}]})
t._must = real_must
assert res[0]["error"] and "refs/heads/used" in g("ls-remote", "--heads", "origin"), res
t._queue = real_queue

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
