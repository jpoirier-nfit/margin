#!/usr/bin/env python3
"""A stand-in for `gh api` for scripts/test-cut-release.sh.

Serves the GitHub git-data endpoints the Cut release tag job calls, and the compare endpoint's status, from
the bare repository $FAKE_REPO, with git plumbing. FAKE_MOVE_MAIN=commit or FAKE_MOVE_MAIN=patch moves main to a new commit when the job
creates its commit or asks to update main, to stand in for someone pushing to main at that moment.
FAKE_BREAK makes one answer wrong, to stand in for an API that misbehaves: truncated (tree listings say
they are truncated), blob (a created blob gets another SHA), tree (a created tree gains a file), commit
(a created commit has no parent) or tag (a created tag points at the commit's parent).
"""
import base64
import json
import os
import subprocess
import sys

REPO = os.environ["FAKE_REPO"]
BREAK = os.environ.get("FAKE_BREAK", "")
BOT = {"GIT_AUTHOR_NAME": "other", "GIT_AUTHOR_EMAIL": "other@example.invalid",
       "GIT_COMMITTER_NAME": "other", "GIT_COMMITTER_EMAIL": "other@example.invalid"}


def git(*args, data=None, env=None, check=True):
    full = dict(os.environ, GIT_DIR=REPO, **(env or {}))
    result = subprocess.run(["git", *args], input=data, capture_output=True, env=full)
    if check and result.returncode != 0:
        refuse(f"git {args[0]} failed: {result.stderr.decode().strip()}")
    return result


def out(*args, **kwargs):
    return git(*args, **kwargs).stdout.decode().strip()


def refuse(message):
    print(f"gh: {message} (HTTP 422)", file=sys.stderr)
    sys.exit(1)


def move_main():
    tip = out("rev-parse", "refs/heads/main")
    other = out("commit-tree", tip + "^{tree}", "-p", tip, "-m", "someone else", env=BOT)
    git("update-ref", "refs/heads/main", other)


def parse(argv):
    if not argv or argv[0] != "api":
        refuse("only gh api is faked")
    method, fields, jq, body, endpoint = None, {}, None, None, ""
    rest = argv[1:]
    i = 0
    while i < len(rest):
        arg = rest[i]
        if arg == "-X":
            method = rest[i + 1]
            i += 2
        elif arg in ("-f", "-F"):
            key, value = rest[i + 1].split("=", 1)
            if arg == "-F" and value in ("true", "false"):
                value = value == "true"
            fields[key] = value
            i += 2
        elif arg == "--jq":
            jq = rest[i + 1]
            i += 2
        elif arg == "--input":
            body = json.load(sys.stdin)
            i += 2
        elif arg == "--paginate":
            i += 1
        else:
            endpoint = arg
            i += 1
    if body is None:
        body = {}
        for key, value in fields.items():
            if "[" in key:
                outer, inner = key.rstrip("]").split("[")
                body.setdefault(outer, {})[inner] = value
            else:
                body[key] = value
    method = method or ("POST" if fields or body else "GET")
    return method, endpoint, body, jq


def ref_object(ref):
    sha = git("rev-parse", "--verify", "--quiet", ref, check=False).stdout.decode().strip()
    if not sha:
        print("gh: Not Found (HTTP 404)", file=sys.stderr)
        sys.exit(1)
    return {"ref": ref, "object": {"type": out("cat-file", "-t", sha), "sha": sha}}


def handle(method, ep, body):
    if method == "GET" and ep.startswith("ref/"):
        return ref_object("refs/" + ep[len("ref/"):])
    if method == "GET" and ep.startswith("matching-refs/"):
        prefix = "refs/" + ep[len("matching-refs/"):]
        refs = [line for line in out("for-each-ref", "--format=%(refname)", "refs/tags/").splitlines()
                if line.startswith(prefix)]
        return [ref_object(r) for r in refs]
    if method == "GET" and ep.startswith("commits/"):
        sha = ep.split("/")[1]
        parents = out("rev-list", "--parents", "-n1", sha).split()[1:]
        return {"sha": sha, "tree": {"sha": out("rev-parse", sha + "^{tree}")},
                "parents": [{"sha": p} for p in parents], "message": out("log", "-1", "--format=%B", sha)}
    if method == "GET" and ep.startswith("trees/"):
        sha = ep.split("/")[1]
        entries = []
        for line in out("ls-tree", "-r", "-t", sha).splitlines():
            meta, path = line.split("\t", 1)
            mode, kind, obj = meta.split()
            entries.append({"path": path, "mode": mode, "type": kind, "sha": obj})
        return {"sha": sha, "tree": entries, "truncated": BREAK == "truncated"}
    if method == "GET" and ep.startswith("blobs/"):
        data = git("cat-file", "blob", ep.split("/")[1]).stdout
        return {"content": base64.encodebytes(data).decode(), "encoding": "base64"}
    if method == "GET" and ep.startswith("tags/"):
        sha = ep.split("/")[1]
        text = out("cat-file", "tag", sha).splitlines()
        head = dict(line.split(" ", 1) for line in text[:3])
        return {"sha": sha, "tag": head["tag"], "object": {"type": head["type"], "sha": head["object"]}}
    if method == "POST" and ep == "blobs":
        if body.get("encoding") != "base64":
            refuse("blob encoding must be base64 here")
        data = base64.b64decode(body["content"]) + (b"x" if BREAK == "blob" else b"")
        return {"sha": out("hash-object", "-w", "--stdin", data=data)}
    if method == "POST" and ep == "trees":
        index = os.path.join(os.environ["FAKE_TMP"], "fake-gh-index")
        env = {"GIT_INDEX_FILE": index}
        git("read-tree", body["base_tree"], env=env)
        for entry in body["tree"]:
            git("update-index", "--add", "--cacheinfo", f"{entry['mode']},{entry['sha']},{entry['path']}", env=env)
        if BREAK == "tree":
            extra = out("hash-object", "-w", "--stdin", data=b"extra\n")
            git("update-index", "--add", "--cacheinfo", f"100644,{extra},extra.txt", env=env)
        sha = out("write-tree", env=env)
        os.remove(index)
        return {"sha": sha}
    if method == "POST" and ep == "commits":
        a, c = body["author"], body["committer"]
        env = {"GIT_AUTHOR_NAME": a["name"], "GIT_AUTHOR_EMAIL": a["email"],
               "GIT_COMMITTER_NAME": c["name"], "GIT_COMMITTER_EMAIL": c["email"]}
        args = ["commit-tree", body["tree"], "-m", body["message"]]
        for parent in [] if BREAK == "commit" else body["parents"]:
            args += ["-p", parent]
        sha = out(*args, env=env)
        if os.environ.get("FAKE_MOVE_MAIN") == "commit":
            move_main()
        return {"sha": sha}
    if method == "PATCH" and ep == "refs/heads/main":
        if body.get("force") is not False:
            refuse("the tag job must send force=false")
        if os.environ.get("FAKE_MOVE_MAIN") == "patch":
            move_main()
        tip = out("rev-parse", "refs/heads/main")
        if git("merge-base", "--is-ancestor", tip, body["sha"], check=False).returncode != 0:
            refuse("Update is not a fast forward")
        git("update-ref", "refs/heads/main", body["sha"], tip)
        return ref_object("refs/heads/main")
    if method == "POST" and ep == "tags":
        t = body["tagger"]
        target = out("rev-parse", body["object"] + "^") if BREAK == "tag" else body["object"]
        text = (f"object {target}\ntype {body['type']}\ntag {body['tag']}\n"
                f"tagger {t['name']} <{t['email']}> 0 +0000\n\n{body['message']}\n")
        return {"sha": out("mktag", data=text.encode())}
    if method == "POST" and ep == "refs":
        if git("rev-parse", "--verify", "--quiet", body["ref"], check=False).returncode == 0:
            refuse("Reference already exists")
        git("update-ref", body["ref"], body["sha"], "")
        return ref_object(body["ref"])
    refuse(f"not faked: {method} {ep}")


def compare(spec):
    base, head = spec.split("...", 1)
    base, head = out("rev-parse", base), out("rev-parse", head)
    if base == head:
        status = "identical"
    elif git("merge-base", "--is-ancestor", base, head, check=False).returncode == 0:
        status = "ahead"
    elif git("merge-base", "--is-ancestor", head, base, check=False).returncode == 0:
        status = "behind"
    else:
        status = "diverged"
    return {"status": status}


def main():
    method, endpoint, body, jq = parse(sys.argv[1:])
    repo = "repos/" + os.environ["GITHUB_REPOSITORY"] + "/"
    prefix = repo + "git/"
    if endpoint is not None and method == "GET" and endpoint.startswith(repo + "compare/"):
        result = json.dumps(compare(endpoint[len(repo + "compare/"):]))
    elif endpoint is None or not endpoint.startswith(prefix):
        refuse(f"not faked: {endpoint}")
    else:
        result = json.dumps(handle(method, endpoint[len(prefix):].split("?")[0], body))
    if jq:
        result = subprocess.run(["jq", "-r", jq], input=result.encode(), capture_output=True, check=True).stdout.decode()
        sys.stdout.write(result)
    else:
        print(result)


main()
