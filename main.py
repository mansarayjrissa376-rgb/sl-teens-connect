"""SL TEENS CONNECT - the server.

One file. It stores everything in a single SQLite database inside the `data/`
folder (accounts, posts, clubs, messages) and saves photos in `data/uploads/`.

Sections: setup -> database -> helpers -> accounts -> posts -> clubs -> people
          -> direct messages (the 👋 rule) -> notifications -> admin -> start
"""
import io
import os
import re
import secrets
import sqlite3
import tempfile
import time
import uuid
from datetime import datetime, timedelta, timezone
from functools import wraps

from flask import Flask, g, jsonify, request, send_file, send_from_directory, session
from PIL import Image, ImageOps
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash, generate_password_hash

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.environ.get("DATA_DIR", os.path.join(BASE_DIR, "data"))
UPLOAD_DIR = os.path.join(DATA_DIR, "uploads")
DB_PATH = os.path.join(DATA_DIR, "slteens.db")
os.makedirs(UPLOAD_DIR, exist_ok=True)

SITE = "SL TEENS CONNECT"
MAX_PHOTOS = 10
MAX_PHOTO_BYTES = 4 * 1024 * 1024
BAD_WORDS = ["fuck", "shit", "bitch", "asshole", "bastard", "dick", "pussy"]   # add more (Krio too)
RESERVED_NAMES = {"admin", "administrator", "moderator", "mod", "staff", "support", "help",
                  "slteens", "slteensconnect", "sl_teens_connect", "official", "system", "root"}
AUTO_HIDE_AFTER = 3          # a post is hidden once this many different people report it

# Who is an admin: set ADMIN_USERNAMES (comma separated) in Replit Secrets.
# If you do not set it, the very first account created becomes the admin.
ADMIN_USERNAMES = {x.strip().lower() for x in os.environ.get("ADMIN_USERNAMES", "").split(",") if x.strip()}

app = Flask(__name__, static_folder="public", static_url_path="/public")
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
app.config["MAX_CONTENT_LENGTH"] = 24 * 1024 * 1024
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0
Image.MAX_IMAGE_PIXELS = 40_000_000


def _secret():
    if os.environ.get("SECRET_KEY"):
        return os.environ["SECRET_KEY"]
    path = os.path.join(DATA_DIR, ".secret_key")
    if os.path.exists(path):
        return open(path).read().strip()
    key = secrets.token_hex(32)
    with open(path, "w") as f:
        f.write(key)
    return key


app.secret_key = _secret()
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=bool(os.environ.get("REPL_ID") or os.environ.get("REPLIT_DEPLOYMENT") or os.environ.get("SECURE_COOKIES")),
    PERMANENT_SESSION_LIFETIME=timedelta(days=60),
)

# ------------------------------------------------------------------ database
SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pw TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  is_admin INTEGER NOT NULL DEFAULT 0,
  is_banned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS clubs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  emoji TEXT NOT NULL DEFAULT '🔥',
  descr TEXT NOT NULL DEFAULT '',
  owner_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS club_members (
  club_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
  PRIMARY KEY (club_id, user_id)
);
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  club_id INTEGER,
  body TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  hidden INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS post_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL, file TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
  body TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS likes (
  post_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
  PRIMARY KEY (post_id, user_id)
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_id INTEGER NOT NULL,
  post_id INTEGER, comment_id INTEGER, user_id INTEGER,
  reason TEXT NOT NULL DEFAULT '',
  resolved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_lo INTEGER NOT NULL, user_hi INTEGER NOT NULL,
  requester_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',      -- pending | accepted | declined
  declined_by INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE (user_lo, user_hi)
);
CREATE TABLE IF NOT EXISTS dm_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dm_id INTEGER NOT NULL, sender_id INTEGER NOT NULL,
  body TEXT NOT NULL, is_wave INTEGER NOT NULL DEFAULT 0,
  is_read INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notifs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL,
  post_id INTEGER, from_user_id INTEGER,
  is_read INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS i_posts ON posts(hidden, id DESC);
CREATE INDEX IF NOT EXISTS i_posts_user ON posts(user_id);
CREATE INDEX IF NOT EXISTS i_posts_club ON posts(club_id);
CREATE INDEX IF NOT EXISTS i_comments ON comments(post_id);
CREATE INDEX IF NOT EXISTS i_notifs ON notifs(user_id, is_read);
CREATE INDEX IF NOT EXISTS i_msgs ON dm_messages(dm_id, id);
"""

STARTER_CLUBS = [
    ("Football Fanatics", "⚽", "Leone Stars, Premier League and street football talk."),
    ("Rap & Music Stage", "🎤", "Share your bars, beats and songs. Get feedback."),
    ("Poetry Lovers", "📝", "Poems, spoken word and creative writing."),
    ("Young Coders", "💻", "Phones, apps, websites and learning to code."),
    ("BECE & WASSCE Study Squad", "📚", "Past questions, study tips and study partners."),
    ("Fashion & Style", "👗", "Gara, tie-dye, tailors and fresh looks."),
    ("Comedy Corner", "😂", "Skits, jokes and memes. Keep it kind."),
    ("Big Ideas Box", "💡", "Pitch your business or community idea. Find people to build it with."),
]


def db():
    if "db" not in g:
        g.db = sqlite3.connect(DB_PATH, timeout=15)
        g.db.row_factory = sqlite3.Row
    return g.db


@app.teardown_appcontext
def _close(_e):
    d = g.pop("db", None)
    if d is not None:
        d.close()


def init_db():
    c = sqlite3.connect(DB_PATH)
    c.execute("PRAGMA journal_mode=WAL")
    c.executescript(SCHEMA)
    if c.execute("SELECT COUNT(*) FROM clubs").fetchone()[0] == 0:
        for name, emoji, descr in STARTER_CLUBS:
            c.execute("INSERT INTO clubs (name, emoji, descr, owner_id, created_at) VALUES (?,?,?,NULL,?)",
                      (name, emoji, descr, iso()))
    c.commit()
    c.close()


# ------------------------------------------------------------------- helpers
def iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def err(msg, code=400):
    return jsonify(error=msg), code


def clean(text, limit=None):
    t = re.sub(r"\n{3,}", "\n\n", str(text or "").replace("\r", "").strip())
    for w in BAD_WORDS:
        t = re.sub(re.escape(w), lambda m: "*" * len(m.group(0)), t, flags=re.IGNORECASE)
    return t[:limit] if limit else t


def safe_link(u):
    u = str(u or "").strip()
    if not u:
        return ""
    if not re.match(r"^https?://", u, re.I):
        u = "https://" + u
    if re.search(r"\s", u) or len(u) > 500:
        return ""
    m = re.match(r"^https?://([^/?#:]+)", u, re.I)
    return u if m and "." in m.group(1) else ""


def like_pattern(q):
    return "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


_hits = {}


def too_many(key, n, per):
    """Very small speed limit: more than n actions in `per` seconds -> True."""
    now = time.time()
    lst = [t for t in _hits.get(key, []) if now - t < per]
    if len(lst) >= n:
        _hits[key] = lst
        return True
    lst.append(now)
    _hits[key] = lst
    if len(_hits) > 20000:
        for k in [k for k, v in _hits.items() if not v or now - v[-1] > 86400]:
            _hits.pop(k, None)
    return False


def ip():
    return request.remote_addr or "?"


def me():
    if "_me" in g:
        return g._me
    g._me = None
    uid = session.get("uid")
    if uid:
        r = db().execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
        if r and not r["is_banned"]:
            g._me = r
        else:
            session.pop("uid", None)
    return g._me


def login_required(f):
    @wraps(f)
    def w(*a, **k):
        if not me():
            return err("Please log in.", 401)
        return f(*a, **k)
    return w


def admin_required(f):
    @wraps(f)
    def w(*a, **k):
        u = me()
        if not u:
            return err("Please log in.", 401)
        if not u["is_admin"]:
            return err("Not allowed.", 403)
        return f(*a, **k)
    return w


def body():
    d = request.get_json(silent=True)
    return d if isinstance(d, dict) else {}


_badge_cache = {"t": 0, "v": {}}


def badges():
    """Yellow badges for the top 3 members of the last 30 days."""
    if time.time() - _badge_cache["t"] < 60:
        return _badge_cache["v"]
    since = (datetime.now(timezone.utc) - timedelta(days=30)).strftime("%Y-%m-%dT%H:%M:%SZ")
    rows = db().execute("""
      WITH s AS (
        SELECT user_id AS uid, 3 AS pts FROM posts WHERE hidden=0 AND created_at>=:s
        UNION ALL SELECT p.user_id, 1 FROM likes l JOIN posts p ON p.id=l.post_id
                  WHERE p.hidden=0 AND p.created_at>=:s AND l.user_id<>p.user_id
        UNION ALL SELECT p.user_id, 2 FROM comments c JOIN posts p ON p.id=c.post_id
                  WHERE p.hidden=0 AND p.created_at>=:s AND c.user_id<>p.user_id)
      SELECT s.uid, SUM(pts) AS score FROM s JOIN users u ON u.id=s.uid AND u.is_banned=0
      GROUP BY s.uid ORDER BY score DESC, s.uid LIMIT 3""", {"s": since}).fetchall()
    labels = ["🏆 Top Creator", "🔥 Rising Star", "⭐ Active"]
    _badge_cache.update(t=time.time(), v={r["uid"]: labels[i] for i, r in enumerate(rows)})
    return _badge_cache["v"]


def pub(row_id, username, city="", bio=""):
    return {"id": row_id, "username": username, "city": city, "badge": badges().get(row_id, "")}


def save_photo(fs):
    """Check it is a real picture, remove hidden data (like GPS location), save a clean JPEG."""
    data = fs.read(MAX_PHOTO_BYTES + 1)
    if not data or len(data) > MAX_PHOTO_BYTES:
        raise ValueError("A picture is too big (max 4 MB each).")
    try:
        im = Image.open(io.BytesIO(data))
        im.verify()
        im = Image.open(io.BytesIO(data))
        im = ImageOps.exif_transpose(im)
        if im.mode in ("RGBA", "LA", "P"):
            im = im.convert("RGBA")
            bg = Image.new("RGB", im.size, (255, 255, 255))
            bg.paste(im, mask=im.split()[-1])
            im = bg
        else:
            im = im.convert("RGB")
        im.thumbnail((1200, 1200))
    except Exception:
        raise ValueError("One of the files is not a picture we can read.")
    name = uuid.uuid4().hex + ".jpg"
    im.save(os.path.join(UPLOAD_DIR, name), "JPEG", quality=82, optimize=True)
    return name


def delete_files(files):
    for f in files:
        try:
            os.remove(os.path.join(UPLOAD_DIR, os.path.basename(f)))
        except OSError:
            pass


def notify(user_id, kind, text, post_id=None, from_id=None):
    if user_id and from_id != user_id:
        db().execute("INSERT INTO notifs (user_id, kind, body, post_id, from_user_id, created_at) VALUES (?,?,?,?,?,?)",
                     (user_id, kind, text, post_id, from_id, iso()))


# ----------------------------------------------------------- web page + safety
@app.before_request
def _csrf():
    if request.path.startswith("/api/") and request.method in ("POST", "PUT", "PATCH", "DELETE"):
        sent = request.headers.get("X-CSRF", "")
        if not sent or not secrets.compare_digest(sent, session.get("csrf", "")):
            return err("Please refresh the page and try again.", 400)


@app.after_request
def _headers(r):
    r.headers["X-Content-Type-Options"] = "nosniff"
    r.headers["X-Frame-Options"] = "DENY"
    r.headers["Referrer-Policy"] = "same-origin"
    r.headers["Content-Security-Policy"] = ("default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; "
                                            "script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; "
                                            "form-action 'self'; object-src 'none'")
    if request.path.startswith("/api/"):
        r.headers["Cache-Control"] = "no-store"
    return r


@app.get("/")
def home():
    return send_file(os.path.join(BASE_DIR, "public", "index.html"), max_age=0)


@app.get("/healthz")
def healthz():
    return "ok"


@app.get("/uploads/<name>")
def uploads(name):
    if not re.fullmatch(r"[0-9a-f]{32}\.jpg", name) or not me():
        return "", 404
    r = send_from_directory(UPLOAD_DIR, name, max_age=86400 * 7)
    r.headers["Cache-Control"] = "private, max-age=604800, immutable"
    return r


@app.errorhandler(404)
def _404(_e):
    return (err("Not found.", 404) if request.path.startswith("/api/") else ("Page not found", 404))


@app.errorhandler(413)
def _413(_e):
    return err("That upload is too big. Try fewer or smaller pictures.", 413)


@app.errorhandler(500)
def _500(_e):
    return err("Something went wrong on our side. Please try again.", 500)


# ------------------------------------------------------------------ accounts
def me_json(u):
    return {"id": u["id"], "username": u["username"], "city": u["city"], "bio": u["bio"], "is_admin": bool(u["is_admin"])}


@app.get("/api/me")
def api_me():
    if "csrf" not in session:
        session["csrf"] = secrets.token_hex(16)
    u = me()
    return jsonify(user=me_json(u) if u else None, csrf=session["csrf"])


@app.post("/api/signup")
def api_signup():
    if too_many("signup:" + ip(), 40, 3600):
        return err("Too many sign-ups from this connection. Please try again later.", 429)
    d = body()
    username = str(d.get("username", "")).strip()
    pw = str(d.get("password", ""))
    city = clean(d.get("city", ""), 40)
    if not d.get("agree"):
        return err("Please tick the box to confirm you are a teenager and will follow the rules.")
    if not re.fullmatch(r"[A-Za-z0-9_]{3,20}", username):
        return err("Username must be 3-20 letters, numbers or _ (no spaces).")
    low = username.lower()
    if low in RESERVED_NAMES or any(w in low for w in BAD_WORDS):
        return err("Please choose a different username.")
    if len(pw) < 8:
        return err("Password must be at least 8 characters.")
    if len(pw) > 100:
        return err("Password is too long.")
    c = db()
    first = c.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0
    is_admin = 1 if (low in ADMIN_USERNAMES or (first and not ADMIN_USERNAMES)) else 0
    try:
        cur = c.execute("INSERT INTO users (username, pw, city, is_admin, created_at) VALUES (?,?,?,?,?)",
                        (username, generate_password_hash(pw), city, is_admin, iso()))
        c.commit()
    except sqlite3.IntegrityError:
        return err("That username is taken. Try another one.", 409)
    session.clear()
    session.permanent = True
    session["uid"] = cur.lastrowid
    session["csrf"] = secrets.token_hex(16)
    g.pop("_me", None)
    return jsonify(user=me_json(me()), csrf=session["csrf"])


@app.post("/api/login")
def api_login():
    d = body()
    username = str(d.get("username", "")).strip()
    pw = str(d.get("password", ""))
    if too_many("login-ip:" + ip(), 80, 600) or too_many("login-u:" + username.lower(), 8, 600):
        return err("Too many tries. Wait a few minutes and try again.", 429)
    r = db().execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
    if not r or not check_password_hash(r["pw"], pw):
        return err("Wrong username or password.", 401)
    if r["is_banned"]:
        return err("This account has been suspended.", 403)
    session.clear()
    session.permanent = True
    session["uid"] = r["id"]
    session["csrf"] = secrets.token_hex(16)
    g.pop("_me", None)
    return jsonify(user=me_json(r), csrf=session["csrf"])


@app.post("/api/logout")
def api_logout():
    session.clear()
    session["csrf"] = secrets.token_hex(16)
    return jsonify(ok=True, csrf=session["csrf"])


@app.patch("/api/me/profile")
@login_required
def api_profile_update():
    d = body()
    bio, city = clean(d.get("bio", ""), 150), clean(d.get("city", ""), 40)
    db().execute("UPDATE users SET bio=?, city=? WHERE id=?", (bio, city, me()["id"]))
    db().commit()
    return jsonify(ok=True)


@app.post("/api/me/delete")
@login_required
def api_delete_account():
    u = me()
    if not check_password_hash(u["pw"], str(body().get("password", ""))):
        return err("Wrong password.", 403)
    c = db()
    uid = u["id"]
    files = [r["file"] for r in c.execute("SELECT file FROM post_images WHERE post_id IN (SELECT id FROM posts WHERE user_id=?)", (uid,))]
    c.execute("DELETE FROM post_images WHERE post_id IN (SELECT id FROM posts WHERE user_id=?)", (uid,))
    c.execute("DELETE FROM comments WHERE post_id IN (SELECT id FROM posts WHERE user_id=?) OR user_id=?", (uid, uid))
    c.execute("DELETE FROM likes WHERE post_id IN (SELECT id FROM posts WHERE user_id=?) OR user_id=?", (uid, uid))
    c.execute("DELETE FROM reports WHERE post_id IN (SELECT id FROM posts WHERE user_id=?) OR reporter_id=? OR user_id=?", (uid, uid, uid))
    c.execute("DELETE FROM posts WHERE user_id=?", (uid,))
    c.execute("DELETE FROM dm_messages WHERE dm_id IN (SELECT id FROM dms WHERE user_lo=? OR user_hi=?)", (uid, uid))
    c.execute("DELETE FROM dms WHERE user_lo=? OR user_hi=?", (uid, uid))
    c.execute("DELETE FROM notifs WHERE user_id=? OR from_user_id=?", (uid, uid))
    c.execute("DELETE FROM club_members WHERE user_id=?", (uid,))
    c.execute("UPDATE clubs SET owner_id=NULL WHERE owner_id=?", (uid,))
    c.execute("DELETE FROM users WHERE id=?", (uid,))
    c.commit()
    delete_files(files)
    session.clear()
    return jsonify(ok=True)


# --------------------------------------------------------------------- posts
POST_SQL = """
SELECT p.id, p.user_id, p.club_id, p.body, p.link, p.created_at, u.username,
       c.name AS club_name, c.emoji AS club_emoji, c.owner_id AS club_owner,
       (SELECT COUNT(*) FROM likes l WHERE l.post_id=p.id) AS likes,
       EXISTS(SELECT 1 FROM likes l WHERE l.post_id=p.id AND l.user_id=:me) AS liked,
       (SELECT COUNT(*) FROM comments m WHERE m.post_id=p.id) AS ncomments
FROM posts p
JOIN users u ON u.id=p.user_id AND u.is_banned=0
LEFT JOIN clubs c ON c.id=p.club_id
"""


def can_delete(row, u):
    return bool(u["is_admin"] or row["user_id"] == u["id"] or (row["club_id"] and row["club_owner"] == u["id"]))


def posts_json(rows):
    u = me()
    ids = [r["id"] for r in rows]
    imgs = {}
    if ids:
        q = "SELECT post_id, file FROM post_images WHERE post_id IN (%s) ORDER BY id" % ",".join("?" * len(ids))
        for r in db().execute(q, ids):
            imgs.setdefault(r["post_id"], []).append("/uploads/" + r["file"])
    bm = badges()
    return [{
        "id": r["id"],
        "user": {"username": r["username"], "badge": bm.get(r["user_id"], "")},
        "text": r["body"], "link": r["link"], "images": imgs.get(r["id"], []),
        "club": {"id": r["club_id"], "name": r["club_name"], "emoji": r["club_emoji"]} if r["club_id"] else None,
        "t": r["created_at"], "likes": r["likes"], "liked": bool(r["liked"]), "ncomments": r["ncomments"],
        "mine": r["user_id"] == u["id"], "can_delete": can_delete(r, u),
    } for r in rows]


def fetch_posts(extra="", params=None, limit=15):
    u = me()
    p = {"me": u["id"], "lim": limit + 1}
    p.update(params or {})
    sql = (POST_SQL + " WHERE p.hidden=0 AND NOT EXISTS(SELECT 1 FROM reports r WHERE r.post_id=p.id AND r.reporter_id=:me) "
           + extra + " ORDER BY p.id DESC LIMIT :lim")
    rows = db().execute(sql, p).fetchall()
    return posts_json(rows[:limit]), len(rows) > limit


@app.get("/api/posts")
@login_required
def api_posts():
    extra, params = "", {}
    before = request.args.get("before", type=int)
    if before:
        extra += " AND p.id<:before"
        params["before"] = before
    club = request.args.get("club", type=int)
    if club:
        extra += " AND p.club_id=:club"
        params["club"] = club
    user = (request.args.get("user") or "").strip()
    if user:
        extra += " AND u.username=:uname"
        params["uname"] = user
    q = (request.args.get("q") or "").strip()[:60]
    if q:
        extra += " AND (p.body LIKE :q ESCAPE '\\' OR u.username LIKE :q ESCAPE '\\')"
        params["q"] = like_pattern(q)
    posts, more = fetch_posts(extra, params)
    return jsonify(posts=posts, more=more)


@app.get("/api/posts/<int:pid>")
@login_required
def api_post_one(pid):
    posts, _ = fetch_posts(" AND p.id=:pid", {"pid": pid}, limit=1)
    return jsonify(post=posts[0]) if posts else err("That post is not available.", 404)


@app.post("/api/posts")
@login_required
def api_post_create():
    u = me()
    if too_many("post:%d" % u["id"], 20, 3600):
        return err("You are posting very fast. Take a short break! ☕", 429)
    text = clean(request.form.get("text", ""), 1500)
    link = safe_link(request.form.get("link", ""))
    if request.form.get("link", "").strip() and not link:
        return err("That link does not look right.")
    club_id = request.form.get("club_id", type=int)
    files = [f for f in request.files.getlist("images") if f and f.filename]
    if not text and not files:
        return err("Write something or add a picture first.")
    if len(files) > MAX_PHOTOS:
        return err("You can add up to %d pictures per post." % MAX_PHOTOS)
    c = db()
    if club_id:
        if not c.execute("SELECT 1 FROM club_members WHERE club_id=? AND user_id=?", (club_id, u["id"])).fetchone():
            return err("Join the club before posting in it.", 403)
    saved = []
    try:
        for f in files:
            saved.append(save_photo(f))
    except ValueError as e:
        delete_files(saved)
        return err(str(e))
    cur = c.execute("INSERT INTO posts (user_id, club_id, body, link, created_at) VALUES (?,?,?,?,?)",
                    (u["id"], club_id or None, text, link, iso()))
    for name in saved:
        c.execute("INSERT INTO post_images (post_id, file) VALUES (?,?)", (cur.lastrowid, name))
    c.commit()
    posts, _ = fetch_posts(" AND p.id=:pid", {"pid": cur.lastrowid}, limit=1)
    return jsonify(post=posts[0])


@app.delete("/api/posts/<int:pid>")
@login_required
def api_post_delete(pid):
    u = me()
    row = db().execute("SELECT p.*, c.owner_id AS club_owner FROM posts p LEFT JOIN clubs c ON c.id=p.club_id WHERE p.id=?", (pid,)).fetchone()
    if not row:
        return err("Post not found.", 404)
    if not can_delete(row, u):
        return err("You can't delete that post.", 403)
    c = db()
    files = [r["file"] for r in c.execute("SELECT file FROM post_images WHERE post_id=?", (pid,))]
    for t in ("post_images", "comments", "likes"):
        c.execute("DELETE FROM %s WHERE post_id=?" % t, (pid,))
    c.execute("UPDATE reports SET resolved=1 WHERE post_id=?", (pid,))
    c.execute("DELETE FROM posts WHERE id=?", (pid,))
    c.commit()
    delete_files(files)
    return jsonify(ok=True)


@app.post("/api/posts/<int:pid>/like")
@login_required
def api_like(pid):
    u = me()
    c = db()
    p = c.execute("SELECT user_id FROM posts WHERE id=? AND hidden=0", (pid,)).fetchone()
    if not p:
        return err("Post not found.", 404)
    if c.execute("SELECT 1 FROM likes WHERE post_id=? AND user_id=?", (pid, u["id"])).fetchone():
        c.execute("DELETE FROM likes WHERE post_id=? AND user_id=?", (pid, u["id"]))
        liked = False
    else:
        if too_many("like:%d" % u["id"], 120, 3600):
            return err("Slow down a little 🙂", 429)
        c.execute("INSERT INTO likes (post_id, user_id) VALUES (?,?)", (pid, u["id"]))
        liked = True
        if not c.execute("SELECT 1 FROM notifs WHERE user_id=? AND kind='like' AND post_id=? AND from_user_id=? AND is_read=0",
                         (p["user_id"], pid, u["id"])).fetchone():
            notify(p["user_id"], "like", "%s liked your post" % u["username"], pid, u["id"])
    c.commit()
    n = c.execute("SELECT COUNT(*) FROM likes WHERE post_id=?", (pid,)).fetchone()[0]
    return jsonify(liked=liked, count=n)


def comments_json(pid):
    u = me()
    bm = badges()
    rows = db().execute("""SELECT m.id, m.user_id, m.body, m.created_at, us.username, p.user_id AS post_owner
                           FROM comments m JOIN users us ON us.id=m.user_id AND us.is_banned=0
                           JOIN posts p ON p.id=m.post_id WHERE m.post_id=? ORDER BY m.id LIMIT 200""", (pid,)).fetchall()
    return [{"id": r["id"], "user": {"username": r["username"], "badge": bm.get(r["user_id"], "")}, "text": r["body"],
             "t": r["created_at"], "can_delete": bool(u["is_admin"] or r["user_id"] == u["id"] or r["post_owner"] == u["id"]),
             "mine": r["user_id"] == u["id"]} for r in rows]


@app.get("/api/posts/<int:pid>/comments")
@login_required
def api_comments(pid):
    if not db().execute("SELECT 1 FROM posts WHERE id=? AND hidden=0", (pid,)).fetchone():
        return err("Post not found.", 404)
    return jsonify(comments=comments_json(pid))


@app.post("/api/posts/<int:pid>/comments")
@login_required
def api_comment_add(pid):
    u = me()
    p = db().execute("SELECT user_id FROM posts WHERE id=? AND hidden=0", (pid,)).fetchone()
    if not p:
        return err("Post not found.", 404)
    if too_many("comment:%d" % u["id"], 60, 3600):
        return err("You are commenting very fast. Take a short break! ☕", 429)
    text = clean(body().get("text", ""), 300)
    if not text:
        return err("Type your comment first.")
    db().execute("INSERT INTO comments (post_id, user_id, body, created_at) VALUES (?,?,?,?)", (pid, u["id"], text, iso()))
    notify(p["user_id"], "comment", "%s commented on your post" % u["username"], pid, u["id"])
    db().commit()
    return jsonify(comments=comments_json(pid))


@app.delete("/api/comments/<int:cid>")
@login_required
def api_comment_delete(cid):
    u = me()
    r = db().execute("SELECT m.*, p.user_id AS post_owner FROM comments m JOIN posts p ON p.id=m.post_id WHERE m.id=?", (cid,)).fetchone()
    if not r:
        return err("Comment not found.", 404)
    if not (u["is_admin"] or r["user_id"] == u["id"] or r["post_owner"] == u["id"]):
        return err("You can't delete that comment.", 403)
    db().execute("DELETE FROM comments WHERE id=?", (cid,))
    db().execute("UPDATE reports SET resolved=1 WHERE comment_id=?", (cid,))
    db().commit()
    return jsonify(ok=True)


REASONS = ["Bullying or harassment", "Nudity or sexual content", "Hate or violence", "Scam or fake account", "Spam", "Something else"]


def _reason():
    r = str(body().get("reason", ""))
    return r if r in REASONS else "Something else"


@app.post("/api/posts/<int:pid>/report")
@login_required
def api_report_post(pid):
    u = me()
    c = db()
    p = c.execute("SELECT user_id FROM posts WHERE id=?", (pid,)).fetchone()
    if not p:
        return err("Post not found.", 404)
    if p["user_id"] == u["id"]:
        return err("That is your own post 🙂")
    if too_many("report:%d" % u["id"], 30, 3600):
        return err("Too many reports. Please wait a bit.", 429)
    if not c.execute("SELECT 1 FROM reports WHERE post_id=? AND reporter_id=?", (pid, u["id"])).fetchone():
        c.execute("INSERT INTO reports (reporter_id, post_id, reason, created_at) VALUES (?,?,?,?)", (u["id"], pid, _reason(), iso()))
        n = c.execute("SELECT COUNT(DISTINCT reporter_id) FROM reports WHERE post_id=? AND resolved=0", (pid,)).fetchone()[0]
        if n >= AUTO_HIDE_AFTER:
            c.execute("UPDATE posts SET hidden=1 WHERE id=?", (pid,))
        c.commit()
    return jsonify(ok=True)


@app.post("/api/comments/<int:cid>/report")
@login_required
def api_report_comment(cid):
    u = me()
    r = db().execute("SELECT user_id FROM comments WHERE id=?", (cid,)).fetchone()
    if not r:
        return err("Comment not found.", 404)
    if r["user_id"] == u["id"]:
        return err("That is your own comment 🙂")
    if not db().execute("SELECT 1 FROM reports WHERE comment_id=? AND reporter_id=?", (cid, u["id"])).fetchone():
        db().execute("INSERT INTO reports (reporter_id, comment_id, reason, created_at) VALUES (?,?,?,?)", (u["id"], cid, _reason(), iso()))
        db().commit()
    return jsonify(ok=True)


@app.post("/api/users/<username>/report")
@login_required
def api_report_user(username):
    u = me()
    t = db().execute("SELECT id FROM users WHERE username=?", (username,)).fetchone()
    if not t or t["id"] == u["id"]:
        return err("Person not found.", 404)
    if not db().execute("SELECT 1 FROM reports WHERE user_id=? AND reporter_id=? AND resolved=0", (t["id"], u["id"])).fetchone():
        db().execute("INSERT INTO reports (reporter_id, user_id, reason, created_at) VALUES (?,?,?,?)", (u["id"], t["id"], _reason(), iso()))
        db().commit()
    return jsonify(ok=True)


# --------------------------------------------------------------------- clubs
def clubs_json(where="", params=None):
    u = me()
    p = {"me": u["id"]}
    p.update(params or {})
    rows = db().execute("""SELECT c.id, c.name, c.emoji, c.descr, c.owner_id,
        (SELECT COUNT(*) FROM club_members m WHERE m.club_id=c.id) AS members,
        EXISTS(SELECT 1 FROM club_members m WHERE m.club_id=c.id AND m.user_id=:me) AS joined
        FROM clubs c %s ORDER BY members DESC, c.name""" % where, p).fetchall()
    return [{"id": r["id"], "name": r["name"], "emoji": r["emoji"], "desc": r["descr"], "members": r["members"],
             "joined": bool(r["joined"]), "owner": r["owner_id"] == u["id"]} for r in rows]


@app.get("/api/clubs")
@login_required
def api_clubs():
    q = (request.args.get("q") or "").strip()[:40]
    if q:
        return jsonify(clubs=clubs_json("WHERE c.name LIKE :q ESCAPE '\\' OR c.descr LIKE :q ESCAPE '\\'", {"q": like_pattern(q)}))
    return jsonify(clubs=clubs_json())


@app.get("/api/clubs/<int:cid>")
@login_required
def api_club(cid):
    cl = clubs_json("WHERE c.id=:cid", {"cid": cid})
    if not cl:
        return err("Club not found.", 404)
    bm = badges()
    rows = db().execute("""SELECT u.id, u.username, u.city FROM club_members m JOIN users u ON u.id=m.user_id AND u.is_banned=0
                           WHERE m.club_id=? ORDER BY u.username LIMIT 60""", (cid,)).fetchall()
    return jsonify(club=cl[0], members=[pub(r["id"], r["username"], r["city"]) for r in rows])


@app.post("/api/clubs")
@login_required
def api_club_create():
    u = me()
    if too_many("club:%d" % u["id"], 5, 86400):
        return err("You can create up to 5 clubs a day.", 429)
    d = body()
    name = clean(d.get("name", ""), 30)
    descr = clean(d.get("desc", ""), 200)
    emoji = str(d.get("emoji", "") or "🔥").strip()[:8] or "🔥"
    if len(name) < 3:
        return err("Club name needs at least 3 letters.")
    c = db()
    try:
        cur = c.execute("INSERT INTO clubs (name, emoji, descr, owner_id, created_at) VALUES (?,?,?,?,?)", (name, emoji, descr, u["id"], iso()))
    except sqlite3.IntegrityError:
        return err("A club with that name already exists. Maybe join it?", 409)
    c.execute("INSERT INTO club_members (club_id, user_id) VALUES (?,?)", (cur.lastrowid, u["id"]))
    c.commit()
    return jsonify(id=cur.lastrowid)


@app.post("/api/clubs/<int:cid>/join")
@login_required
def api_club_join(cid):
    u = me()
    c = db()
    cl = c.execute("SELECT owner_id FROM clubs WHERE id=?", (cid,)).fetchone()
    if not cl:
        return err("Club not found.", 404)
    if c.execute("SELECT 1 FROM club_members WHERE club_id=? AND user_id=?", (cid, u["id"])).fetchone():
        if cl["owner_id"] == u["id"]:
            return err("Club owners can't leave their own club.")
        c.execute("DELETE FROM club_members WHERE club_id=? AND user_id=?", (cid, u["id"]))
        joined = False
    else:
        c.execute("INSERT INTO club_members (club_id, user_id) VALUES (?,?)", (cid, u["id"]))
        joined = True
    c.commit()
    return jsonify(joined=joined)


# -------------------------------------------------------------------- people
def dm_row(a, b):
    lo, hi = sorted((a, b))
    return db().execute("SELECT * FROM dms WHERE user_lo=? AND user_hi=?", (lo, hi)).fetchone()


def dm_status(row, myid):
    if not row:
        return "none"
    if row["status"] == "pending":
        return "pending_out" if row["requester_id"] == myid else "pending_in"
    return row["status"]


@app.get("/api/members")
@login_required
def api_members():
    bm = badges()
    top = list(bm.keys())
    rows = db().execute("SELECT id, username, city FROM users WHERE is_banned=0 ORDER BY id DESC LIMIT 40").fetchall()
    rows = sorted(rows, key=lambda r: (r["id"] not in top, -r["id"]))[:15]
    me_id = me()["id"]
    out = []
    for r in rows:
        if r["id"] == me_id:
            continue
        d = pub(r["id"], r["username"], r["city"])
        d["dm"] = dm_status(dm_row(me_id, r["id"]), me_id)
        out.append(d)
    return jsonify(members=out)


@app.get("/api/search")
@login_required
def api_search():
    q = (request.args.get("q") or "").strip()[:40]
    me_id = me()["id"]
    people = []
    if q:
        rows = db().execute("SELECT id, username, city FROM users WHERE is_banned=0 AND id<>:me AND (username LIKE :q ESCAPE '\\' OR city LIKE :q ESCAPE '\\') ORDER BY username LIMIT 20",
                            {"me": me_id, "q": like_pattern(q)}).fetchall()
    else:
        rows = db().execute("SELECT id, username, city FROM users WHERE is_banned=0 AND id<>? ORDER BY id DESC LIMIT 10", (me_id,)).fetchall()
    for r in rows:
        d = pub(r["id"], r["username"], r["city"])
        d["dm"] = dm_status(dm_row(me_id, r["id"]), me_id)
        people.append(d)
    clubs = clubs_json("WHERE c.name LIKE :q ESCAPE '\\' OR c.descr LIKE :q ESCAPE '\\'", {"q": like_pattern(q)}) if q else clubs_json()
    posts = []
    if q:
        posts, _ = fetch_posts(" AND (p.body LIKE :q ESCAPE '\\' OR u.username LIKE :q ESCAPE '\\')", {"q": like_pattern(q)}, limit=10)
    return jsonify(clubs=clubs, people=people, posts=posts)


@app.get("/api/users/<username>")
@login_required
def api_user(username):
    u = me()
    r = db().execute("SELECT id, username, city, bio, created_at FROM users WHERE username=? AND is_banned=0", (username,)).fetchone()
    if not r:
        return err("Person not found.", 404)
    c = db()
    nposts = c.execute("SELECT COUNT(*) FROM posts WHERE user_id=? AND hidden=0", (r["id"],)).fetchone()[0]
    nlikes = c.execute("SELECT COUNT(*) FROM likes l JOIN posts p ON p.id=l.post_id WHERE p.user_id=? AND p.hidden=0", (r["id"],)).fetchone()[0]
    clubs = c.execute("SELECT c.id, c.name, c.emoji FROM clubs c JOIN club_members m ON m.club_id=c.id WHERE m.user_id=? ORDER BY c.name", (r["id"],)).fetchall()
    row = dm_row(u["id"], r["id"])
    d = pub(r["id"], r["username"], r["city"])
    d.update(bio=r["bio"], me=r["id"] == u["id"], posts=nposts, likes=nlikes,
             clubs=[{"id": x["id"], "name": x["name"], "emoji": x["emoji"]} for x in clubs],
             dm=dm_status(row, u["id"]))
    return jsonify(user=d)


# -------------------------------------------- direct messages: the 👋 rule
# 1. You can only send a 👋 first (one time).   2. They must Accept.
# 3. Only then can either of you type messages. 4. If they Decline (or you Block), it stays closed.
def other_user(username):
    return db().execute("SELECT id, username, city FROM users WHERE username=? AND is_banned=0", (username,)).fetchone()


def msgs_json(dm_id, myid, after=0):
    rows = db().execute("SELECT id, sender_id, body, is_wave, created_at FROM dm_messages WHERE dm_id=? AND id>? ORDER BY id LIMIT 300", (dm_id, after)).fetchall()
    return [{"id": r["id"], "mine": r["sender_id"] == myid, "text": r["body"], "wave": bool(r["is_wave"]), "t": r["created_at"]} for r in rows]


@app.get("/api/dm")
@login_required
def api_dm_list():
    u = me()
    c = db()
    reqs, chats = [], []
    rows = c.execute("""SELECT d.*, CASE WHEN d.user_lo=:me THEN d.user_hi ELSE d.user_lo END AS other
                        FROM dms d WHERE (d.user_lo=:me OR d.user_hi=:me) AND d.status IN ('pending','accepted') ORDER BY d.id DESC""", {"me": u["id"]}).fetchall()
    for d in rows:
        o = c.execute("SELECT username, city FROM users WHERE id=? AND is_banned=0", (d["other"],)).fetchone()
        if not o:
            continue
        st = dm_status(d, u["id"])
        if st == "pending_in":
            reqs.append({"username": o["username"], "t": d["created_at"]})
        else:
            last = c.execute("SELECT body, created_at FROM dm_messages WHERE dm_id=? ORDER BY id DESC LIMIT 1", (d["id"],)).fetchone()
            unread = c.execute("SELECT COUNT(*) FROM dm_messages WHERE dm_id=? AND sender_id<>? AND is_read=0 AND is_wave=0", (d["id"], u["id"])).fetchone()[0]
            chats.append({"username": o["username"], "status": st, "last": last["body"] if last else "", "t": last["created_at"] if last else d["created_at"], "unread": unread})
    return jsonify(requests=reqs, chats=chats)


@app.get("/api/dm/<username>")
@login_required
def api_dm_get(username):
    u = me()
    o = other_user(username)
    if not o or o["id"] == u["id"]:
        return err("Person not found.", 404)
    row = dm_row(u["id"], o["id"])
    st = dm_status(row, u["id"])
    after = request.args.get("after", 0, type=int)
    msgs = []
    if row:
        db().execute("UPDATE dm_messages SET is_read=1 WHERE dm_id=? AND sender_id<>? AND is_read=0", (row["id"], u["id"]))
        db().commit()
        msgs = msgs_json(row["id"], u["id"], after)
    return jsonify(status=st, declined_by_me=bool(row and row["declined_by"] == u["id"]),
                   other=pub(o["id"], o["username"], o["city"]), messages=msgs)


@app.post("/api/dm/<username>/wave")
@login_required
def api_dm_wave(username):
    u = me()
    o = other_user(username)
    if not o or o["id"] == u["id"]:
        return err("Person not found.", 404)
    if dm_row(u["id"], o["id"]):
        return err("You already sent a 👋 to this person.", 409)
    if too_many("wave:%d" % u["id"], 15, 86400):
        return err("You have sent a lot of 👋 today. Try again tomorrow.", 429)
    lo, hi = sorted((u["id"], o["id"]))
    c = db()
    try:
        cur = c.execute("INSERT INTO dms (user_lo, user_hi, requester_id, status, created_at) VALUES (?,?,?,'pending',?)", (lo, hi, u["id"], iso()))
    except sqlite3.IntegrityError:
        return err("You already sent a 👋 to this person.", 409)
    c.execute("INSERT INTO dm_messages (dm_id, sender_id, body, is_wave, created_at) VALUES (?,?,?,1,?)", (cur.lastrowid, u["id"], "👋", iso()))
    c.commit()
    return jsonify(status="pending_out")


@app.post("/api/dm/<username>/accept")
@login_required
def api_dm_accept(username):
    u = me()
    o = other_user(username)
    row = dm_row(u["id"], o["id"]) if o else None
    if not row or row["status"] != "pending" or row["requester_id"] == u["id"]:
        return err("There is no 👋 request to accept.", 400)
    db().execute("UPDATE dms SET status='accepted' WHERE id=?", (row["id"],))
    notify(o["id"], "dm", "%s accepted your 👋. You can chat now!" % u["username"], None, u["id"])
    db().commit()
    return jsonify(status="accepted")


@app.post("/api/dm/<username>/decline")
@login_required
def api_dm_decline(username):
    u = me()
    o = other_user(username)
    row = dm_row(u["id"], o["id"]) if o else None
    if not row or row["status"] != "pending" or row["requester_id"] == u["id"]:
        return err("There is no 👋 request to decline.", 400)
    db().execute("UPDATE dms SET status='declined', declined_by=? WHERE id=?", (u["id"], row["id"]))
    db().commit()
    return jsonify(status="declined")


@app.post("/api/dm/<username>/block")
@login_required
def api_dm_block(username):
    u = me()
    o = other_user(username)
    row = dm_row(u["id"], o["id"]) if o else None
    if not row:
        return err("No chat to block.", 400)
    db().execute("UPDATE dms SET status='declined', declined_by=? WHERE id=?", (u["id"], row["id"]))
    db().commit()
    return jsonify(status="declined")


@app.post("/api/dm/<username>/messages")
@login_required
def api_dm_send(username):
    u = me()
    o = other_user(username)
    row = dm_row(u["id"], o["id"]) if o else None
    if not row or row["status"] != "accepted":          # the rule, enforced on the server
        return err("You can only chat after they accept your 👋.", 403)
    if too_many("msg:%d" % u["id"], 120, 3600):
        return err("You are sending messages very fast. Take a short break! ☕", 429)
    text = clean(body().get("text", ""), 500)
    if not text:
        return err("Type a message first.")
    cur = db().execute("INSERT INTO dm_messages (dm_id, sender_id, body, created_at) VALUES (?,?,?,?)", (row["id"], u["id"], text, iso()))
    db().commit()
    return jsonify(message={"id": cur.lastrowid, "mine": True, "text": text, "wave": False, "t": iso()})


# ------------------------------------------------------------- notifications
@app.get("/api/counts")
@login_required
def api_counts():
    u = me()
    c = db()
    unread = c.execute("SELECT COUNT(*) FROM notifs WHERE user_id=? AND is_read=0", (u["id"],)).fetchone()[0]
    reqs = c.execute("SELECT COUNT(*) FROM dms WHERE status='pending' AND requester_id<>? AND (user_lo=? OR user_hi=?)", (u["id"], u["id"], u["id"])).fetchone()[0]
    msgs = c.execute("""SELECT COUNT(*) FROM dm_messages m JOIN dms d ON d.id=m.dm_id
                        WHERE d.status='accepted' AND (d.user_lo=? OR d.user_hi=?) AND m.sender_id<>? AND m.is_read=0 AND m.is_wave=0""", (u["id"], u["id"], u["id"])).fetchone()[0]
    return jsonify(unread=unread, requests=reqs, messages=msgs)


@app.get("/api/notifications")
@login_required
def api_notifs():
    u = me()
    rows = db().execute("""SELECT n.id, n.kind, n.body, n.post_id, n.is_read, n.created_at, us.username AS from_name
                           FROM notifs n LEFT JOIN users us ON us.id=n.from_user_id
                           WHERE n.user_id=? ORDER BY n.id DESC LIMIT 50""", (u["id"],)).fetchall()
    return jsonify(items=[{"id": r["id"], "kind": r["kind"], "text": r["body"], "post_id": r["post_id"], "from": r["from_name"],
                           "read": bool(r["is_read"]), "t": r["created_at"]} for r in rows])


@app.post("/api/notifications/read")
@login_required
def api_notifs_read():
    db().execute("UPDATE notifs SET is_read=1 WHERE user_id=?", (me()["id"],))
    db().commit()
    return jsonify(ok=True)


# --------------------------------------------------------------------- admin
@app.get("/api/admin/overview")
@admin_required
def api_admin():
    c = db()
    stats = {"members": c.execute("SELECT COUNT(*) FROM users").fetchone()[0],
             "posts": c.execute("SELECT COUNT(*) FROM posts").fetchone()[0],
             "clubs": c.execute("SELECT COUNT(*) FROM clubs").fetchone()[0],
             "reports": c.execute("SELECT COUNT(*) FROM reports WHERE resolved=0").fetchone()[0]}
    rows = c.execute("""SELECT r.id, r.reason, r.created_at, r.post_id, r.comment_id, r.user_id,
        ru.username AS reporter,
        p.body AS post_body, p.hidden AS post_hidden, p.user_id AS post_author_id, pu.username AS post_author,
        m.body AS comment_body, m.post_id AS comment_post, m.user_id AS comment_author_id, mu.username AS comment_author,
        tu.username AS target_user, tu.is_banned AS target_banned,
        (SELECT COUNT(*) FROM post_images i WHERE i.post_id=r.post_id) AS post_images
        FROM reports r JOIN users ru ON ru.id=r.reporter_id
        LEFT JOIN posts p ON p.id=r.post_id LEFT JOIN users pu ON pu.id=p.user_id
        LEFT JOIN comments m ON m.id=r.comment_id LEFT JOIN users mu ON mu.id=m.user_id
        LEFT JOIN users tu ON tu.id=r.user_id
        WHERE r.resolved=0 ORDER BY r.id DESC LIMIT 100""").fetchall()
    users = c.execute("SELECT id, username, city, is_admin, is_banned, created_at FROM users ORDER BY id DESC LIMIT 100").fetchall()
    return jsonify(stats=stats, reports=[dict(r) for r in rows], users=[dict(x) for x in users])


@app.post("/api/admin/reports/<int:rid>/resolve")
@admin_required
def api_admin_resolve(rid):
    c = db()
    r = c.execute("SELECT post_id FROM reports WHERE id=?", (rid,)).fetchone()
    c.execute("UPDATE reports SET resolved=1 WHERE id=?", (rid,))
    if r and r["post_id"] and not c.execute("SELECT 1 FROM reports WHERE post_id=? AND resolved=0", (r["post_id"],)).fetchone():
        c.execute("UPDATE posts SET hidden=0 WHERE id=?", (r["post_id"],))     # dismissed -> post comes back
    c.commit()
    return jsonify(ok=True)


@app.post("/api/admin/users/<int:uid>/ban")
@admin_required
def api_admin_ban(uid):
    if uid == me()["id"]:
        return err("You can't ban yourself.")
    r = db().execute("SELECT is_banned FROM users WHERE id=?", (uid,)).fetchone()
    if not r:
        return err("Person not found.", 404)
    db().execute("UPDATE users SET is_banned=? WHERE id=?", (0 if r["is_banned"] else 1, uid))
    db().commit()
    _badge_cache["t"] = 0
    return jsonify(banned=not r["is_banned"])


@app.delete("/api/admin/clubs/<int:cid>")
@admin_required
def api_admin_club_delete(cid):
    c = db()
    c.execute("UPDATE posts SET club_id=NULL WHERE club_id=?", (cid,))
    c.execute("DELETE FROM club_members WHERE club_id=?", (cid,))
    c.execute("DELETE FROM clubs WHERE id=?", (cid,))
    c.commit()
    return jsonify(ok=True)


@app.get("/admin/backup")
def admin_backup():
    u = me()
    if not u or not u["is_admin"]:
        return "Not allowed", 403
    fd, path = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    src, dst = sqlite3.connect(DB_PATH), sqlite3.connect(path)
    src.backup(dst)
    src.close()
    dst.close()
    resp = send_file(path, as_attachment=True, download_name="sl-teens-backup-%s.db" % datetime.now().strftime("%Y%m%d"))
    resp.call_on_close(lambda: os.path.exists(path) and os.remove(path))
    return resp


init_db()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)), debug=False, threaded=True)
