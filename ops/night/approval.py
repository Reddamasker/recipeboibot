"""Public, read-only GitHub release authorizations. No local Git credentials."""
import datetime as dt
import json
import re
import sys
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

MSK = ZoneInfo("Europe/Moscow")
REPO = "Reddamasker/recipeboibot"
REPO_ID, OWNER = 1379772883, 20170593
API = "https://api.github.com/repos/" + REPO
BLOCKED = "529d609dc9e56529e82aab76cc121fb9cbca08f3"
SHA = r"[0-9a-f]{40}"
COMMAND = re.compile(r"/dishfinder (20\d\d-\d\d-\d\d) (" + SHA + r") qa-ok")


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def get(path):
    req = urllib.request.Request(API + path, headers={"Accept": "application/vnd.github+json",
        "User-Agent": "DishFinder-night", "Cache-Control": "no-cache"})
    with urllib.request.build_opener(NoRedirect).open(req, timeout=16) as response:
        require(response.status == 200 and response.url == req.full_url, "unexpected GitHub response")
        require('rel="next"' not in response.headers.get("Link", ""), "ambiguous GitHub page")
        return json.loads(response.read(4 * 1024**2))


def start(day):
    value = dt.date.fromisoformat(day)
    require(day == value.isoformat(), "non-canonical date")
    return dt.datetime.combine(value, dt.time(3), MSK)


def parse(row, now):
    user = row.get("user") or {}
    if (user.get("id"), user.get("login"), user.get("type"), row.get("author_association")) != (
            OWNER, "Reddamasker", "User", "OWNER") or row.get("performed_via_github_app"):
        return None
    match = COMMAND.fullmatch((row.get("body") or "").strip())
    issue = re.fullmatch(re.escape(API) + r"/issues/([1-9]\d*)", row.get("issue_url", ""))
    if not match or not issue or row["updated_at"] != row["created_at"]:
        return None
    day, revision = match.groups()
    pr = int(issue[1])
    comment = row["id"]
    if pr <= 7 or revision == BLOCKED or type(comment) is not int or comment <= 0:
        return None
    created = dt.datetime.fromisoformat(row["created_at"].replace("Z", "+00:00"))
    try:
        slot = start(day)
    except ValueError:
        return None
    if not (slot - dt.timedelta(hours=24) < created <= now < slot + dt.timedelta(hours=2)):
        return None
    return dict(date=day, revision=revision, pr=pr, comment=comment, created=row["created_at"])


def candidates(now):
    since = (now - dt.timedelta(days=1)).astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    rows = get("/issues/comments?per_page=100&sort=created&direction=desc&since=" + urllib.parse.quote(since))
    require(isinstance(rows, list), "invalid comments")
    return [auth for row in rows if (auth := parse(row, now))]


def validate(auth, now, trial=False):
    pr, revision = auth["pr"], auth["revision"]
    require(type(pr) is int and pr > 7 and re.fullmatch(SHA, revision) and revision != BLOCKED, "blocked target")
    require(type(trial) is bool, "invalid mode")
    if not trial:
        row = get("/issues/comments/" + str(auth["comment"]))
        require(parse(row, now) == auth, "approval missing, changed or expired")
    data = get("/pulls/" + str(pr))
    base = data["base"]
    require(data["number"] == pr and base["ref"] == "main" and base["repo"]["id"] == REPO_ID
            and base["repo"]["full_name"] == REPO and base["repo"]["owner"]["id"] == OWNER
            and data["head"]["repo"]["id"] == REPO_ID and data["draft"] is False, "wrong repository or PR")
    if trial:
        require(data["state"] == "open" and not data["merged"] and data["head"]["sha"] == revision,
                "rehearsal head changed")
        return base["sha"]
    require(data["state"] == "closed" and data["merged"] is True and data["merge_commit_sha"] == revision
            and data["merged_at"] <= auth["created"], "not the approved merge")
    return revision  # night.py independently verifies the current main ref via git ls-remote.


if __name__ == "__main__":
    try:
        plan = json.load(sys.stdin)
        require(validate(plan["authorization"], dt.datetime.now(MSK), plan["trialOnly"]) == plan["base"],
                "approval base changed")
    except Exception:
        sys.exit("GitHub authorization could not be verified")
