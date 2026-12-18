"""House Cup scoreboard for a Harry Potter birthday party."""

from __future__ import annotations

import json
import logging
import os
import queue
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path

from flask import Flask, Response, g, jsonify, render_template, request

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "data" / "scores.db"

HOUSES = (
    {"slug": "gryffindor", "name": "Griffendél", "trait": "Bátorság", "animal": "Oroszlán"},
    {"slug": "hufflepuff", "name": "Hugrabug", "trait": "Hűség", "animal": "Borz"},
    {"slug": "ravenclaw", "name": "Hollóhát", "trait": "Bölcsesség", "animal": "Sas"},
    {"slug": "slytherin", "name": "Mardekár", "trait": "Nagyravágyás", "animal": "Kígyó"},
)

BANNER_ORDER = ("gryffindor", "ravenclaw", "slytherin", "hufflepuff")

CHALLENGES = (
    "Teszlek süveg",
    "Bájitaltan",
    "Kviddicsváltó",
    "Pálcapárbaj",
    "Cikeszvadászat",
    "Gyógynövénytan",
    "Rejtvényforduló",
    "Nagytermi lakoma",
)

POINT_MIN = -500
POINT_MAX = 500
REASON_MAX = 80
HISTORY_LIMIT = 20

_subscribers: list[queue.Queue] = []
_subscribers_lock = threading.Lock()


def create_app() -> Flask:
    app = Flask(__name__)
    app.config["TEMPLATES_AUTO_RELOAD"] = True
    init_db()

    @app.before_request
    def open_db():
        if request.endpoint in {"static", "events"}:
            return
        origin = request.headers.get("Origin")
        if request.method == "POST" and origin and origin != request.host_url.rstrip("/"):
            return jsonify({"error": "Idegen oldalról érkező kérés blokkolva."}), 403
        conn = sqlite3.connect(DB_PATH, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        g.db = conn

    @app.teardown_request
    def close_db(_exc):
        conn = g.pop("db", None)
        if conn is not None:
            conn.close()

    @app.after_request
    def no_store(response):
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    def board_page(board_only: bool):
        board = load_scoreboard()
        scores = {house["slug"]: house["points"] for house in board["houses"]}
        board_json = json.dumps(board).replace("<", "\\u003c")
        by_slug = {house["slug"]: house for house in HOUSES}
        return render_template(
            "index.html",
            houses=[by_slug[slug] for slug in BANNER_ORDER],
            challenges=CHALLENGES,
            scores=scores,
            board_json=board_json,
            board_only=board_only,
        )

    @app.get("/")
    def index():
        return board_page(False)

    @app.get("/eredmeny")
    def result():
        return board_page(True)

    @app.get("/api/scoreboard")
    def scoreboard():
        return jsonify(load_scoreboard())

    @app.get("/api/events")
    def events():
        def stream():
            subscriber = subscribe()
            try:
                yield f"data: {json.dumps(read_scoreboard())}\n\n"
                while True:
                    try:
                        payload = subscriber.get(timeout=20)
                    except queue.Empty:
                        yield ": ping\n\n"
                        continue
                    yield f"data: {payload}\n\n"
            finally:
                unsubscribe(subscriber)

        return Response(
            stream(),
            mimetype="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )

    @app.post("/api/points")
    def add_points():
        body = request.get_json(silent=True) or {}
        slug = str(body.get("house", "")).strip().lower()
        reason = str(body.get("reason", "")).strip()
        points, error = parse_points(body.get("points"))
        if error:
            return jsonify({"error": error}), 400
        if len(reason) > REASON_MAX:
            return jsonify({"error": f"A megjegyzés legfeljebb {REASON_MAX} karakter lehet."}), 400
        if slug not in {house["slug"] for house in HOUSES}:
            return jsonify({"error": "Ismeretlen ház."}), 400

        def work():
            house = g.db.execute("SELECT id FROM houses WHERE slug = ?", (slug,)).fetchone()
            if house is None:
                return jsonify({"error": "Ismeretlen ház."}), 400
            now = datetime.now(timezone.utc).isoformat(timespec="seconds")
            g.db.execute(
                "UPDATE houses SET points = points + ? WHERE id = ?",
                (points, house["id"]),
            )
            g.db.execute(
                """
                INSERT INTO events (house_id, points, reason, created_at)
                VALUES (?, ?, ?, ?)
                """,
                (house["id"], points, reason, now),
            )
            return None

        return in_transaction(app, work)

    @app.post("/api/undo")
    def undo():
        def work():
            last = g.db.execute(
                """
                SELECT id, house_id, points
                FROM events
                ORDER BY id DESC
                LIMIT 1
                """
            ).fetchone()
            if last is None:
                return jsonify({"error": "Nincs mit visszavonni."}), 400
            g.db.execute(
                "UPDATE houses SET points = points - ? WHERE id = ?",
                (last["points"], last["house_id"]),
            )
            deleted = g.db.execute("DELETE FROM events WHERE id = ?", (last["id"],))
            if deleted.rowcount != 1:
                return jsonify({"error": "Ezt a pontot nem sikerült visszavonni."}), 409
            return None

        return in_transaction(app, work)

    @app.post("/api/reset-house")
    def reset_house():
        body = request.get_json(silent=True) or {}
        slug = str(body.get("house", "")).strip().lower()
        if slug not in {house["slug"] for house in HOUSES}:
            return jsonify({"error": "Ismeretlen ház."}), 400

        def work():
            house = g.db.execute(
                "SELECT id, name, points FROM houses WHERE slug = ?",
                (slug,),
            ).fetchone()
            if house is None:
                return jsonify({"error": "Ismeretlen ház."}), 400
            if house["points"] == 0:
                return jsonify({"error": f"{house['name']} már nulla ponton áll."}), 400
            now = datetime.now(timezone.utc).isoformat(timespec="seconds")
            g.db.execute("UPDATE houses SET points = 0 WHERE id = ?", (house["id"],))
            g.db.execute(
                """
                INSERT INTO events (house_id, points, reason, created_at)
                VALUES (?, ?, ?, ?)
                """,
                (house["id"], -house["points"], "Nullázás", now),
            )
            return None

        return in_transaction(app, work)

    @app.post("/api/reset")
    def reset():
        def work():
            g.db.execute("UPDATE houses SET points = 0")
            g.db.execute("DELETE FROM events")
            g.db.execute("DELETE FROM meta")
            return None

        return in_transaction(app, work)

    @app.post("/api/finish")
    def finish():
        def work():
            houses = g.db.execute("SELECT slug, name, points FROM houses").fetchall()
            if not houses or all(house["points"] == 0 for house in houses):
                return jsonify({"error": "Még nincs pont. Adj pontot, aztán fejezd be a kupát."}), 400
            top = max(house["points"] for house in houses)
            winners = [house["slug"] for house in houses if house["points"] == top]
            g.db.execute(
                """
                INSERT INTO meta (key, value) VALUES ('finished', '1')
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
                """
            )
            g.db.execute(
                """
                INSERT INTO meta (key, value) VALUES ('winner_points', ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
                """,
                (str(top),),
            )
            g.db.execute(
                """
                INSERT INTO meta (key, value) VALUES ('winners', ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
                """,
                (",".join(winners),),
            )
            return None

        return in_transaction(app, work)

    return app


def parse_points(raw) -> tuple[int | None, str | None]:
    if isinstance(raw, bool) or isinstance(raw, str) or raw is None:
        return None, f"Egész szám {POINT_MIN} és {POINT_MAX} között, a nulla nem lehet."
    if isinstance(raw, float):
        if not raw.is_integer():
            return None, f"Egész szám {POINT_MIN} és {POINT_MAX} között, a nulla nem lehet."
        raw = int(raw)
    if not isinstance(raw, int):
        return None, f"Egész szám {POINT_MIN} és {POINT_MAX} között, a nulla nem lehet."
    if raw == 0 or raw < POINT_MIN or raw > POINT_MAX:
        return None, f"Egész szám {POINT_MIN} és {POINT_MAX} között, a nulla nem lehet."
    return raw, None


def in_transaction(app: Flask, work):
    try:
        g.db.execute("BEGIN IMMEDIATE")
        error = work()
        if error is not None:
            g.db.execute("ROLLBACK")
            return error
        g.db.execute("COMMIT")
    except sqlite3.Error:
        try:
            g.db.execute("ROLLBACK")
        except sqlite3.Error:
            pass
        app.logger.exception("database write failed")
        return jsonify({"error": "A módosítást nem sikerült elmenteni."}), 500
    board = load_scoreboard()
    publish_board(board)
    return jsonify(board)


def subscribe() -> queue.Queue:
    subscriber: queue.Queue = queue.Queue(maxsize=8)
    with _subscribers_lock:
        _subscribers.append(subscriber)
    return subscriber


def unsubscribe(subscriber: queue.Queue) -> None:
    with _subscribers_lock:
        if subscriber in _subscribers:
            _subscribers.remove(subscriber)


def publish_board(board: dict) -> None:
    payload = json.dumps(board)
    with _subscribers_lock:
        listeners = list(_subscribers)
    for subscriber in listeners:
        try:
            subscriber.put_nowait(payload)
        except queue.Full:
            try:
                subscriber.get_nowait()
            except queue.Empty:
                pass
            try:
                subscriber.put_nowait(payload)
            except queue.Full:
                pass


def read_scoreboard() -> dict:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        return load_scoreboard(conn)
    finally:
        conn.close()


def game_result(db) -> tuple[bool, list[dict]]:
    finished_row = db.execute("SELECT value FROM meta WHERE key = 'finished'").fetchone()
    if finished_row is None or finished_row["value"] != "1":
        return False, []
    winners_row = db.execute("SELECT value FROM meta WHERE key = 'winners'").fetchone()
    points_row = db.execute("SELECT value FROM meta WHERE key = 'winner_points'").fetchone()
    slugs = [slug for slug in (winners_row["value"] if winners_row else "").split(",") if slug]
    if not slugs or points_row is None:
        return False, []
    points = int(points_row["value"])
    placeholders = ",".join("?" for _ in slugs)
    rows = db.execute(
        f"SELECT slug, name FROM houses WHERE slug IN ({placeholders})",
        slugs,
    ).fetchall()
    by_slug = {row["slug"]: row["name"] for row in rows}
    winners = [
        {"slug": slug, "name": by_slug[slug], "points": points}
        for slug in slugs
        if slug in by_slug
    ]
    return bool(winners), winners


def load_scoreboard(conn=None) -> dict:
    db = conn if conn is not None else g.db
    houses = db.execute(
        "SELECT slug, name, trait, points FROM houses ORDER BY id"
    ).fetchall()
    events = db.execute(
        """
        SELECT e.id, h.slug, h.name, e.points, e.reason, e.created_at
        FROM events e
        JOIN houses h ON h.id = e.house_id
        ORDER BY e.id DESC
        LIMIT ?
        """,
        (HISTORY_LIMIT,),
    ).fetchall()
    finished, winners = game_result(db)
    return {
        "houses": [dict(row) for row in houses],
        "events": [dict(row) for row in events],
        "finished": finished,
        "winners": winners,
    }


def init_db() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS houses (
            id INTEGER PRIMARY KEY,
            slug TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            trait TEXT NOT NULL,
            points INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS events (
            id INTEGER PRIMARY KEY,
            house_id INTEGER NOT NULL REFERENCES houses(id),
            points INTEGER NOT NULL,
            reason TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        """
    )
    for house in HOUSES:
        conn.execute(
            "INSERT OR IGNORE INTO houses (slug, name, trait) VALUES (?, ?, ?)",
            (house["slug"], house["name"], house["trait"]),
        )
        conn.execute(
            "UPDATE houses SET name = ?, trait = ? WHERE slug = ?",
            (house["name"], house["trait"], house["slug"]),
        )
    for english, hungarian in (
        ("Sorting Ceremony", "Teszlek süveg"),
        ("Potion Class", "Bájitaltan"),
        ("Quidditch Relay", "Kviddicsváltó"),
        ("Wand Duel", "Pálcapárbaj"),
        ("Snitch Hunt", "Cikeszvadászat"),
        ("Herbology", "Gyógynövénytan"),
        ("Riddle Round", "Rejtvényforduló"),
        ("Great Hall Feast", "Nagytermi lakoma"),
        ("Points", "Pont"),
    ):
        conn.execute("UPDATE events SET reason = ? WHERE reason = ?", (hungarian, english))
    conn.commit()
    conn.close()


app = create_app()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    app.run(
        host=os.environ.get("HOST", "127.0.0.1"),
        port=int(os.environ.get("PORT", "5000")),
        debug=os.environ.get("FLASK_DEBUG") == "1",
        threaded=True,
    )
