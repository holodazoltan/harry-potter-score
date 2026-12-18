# Harry Potter Score

A house-cup scoreboard for a Harry Potter birthday party. Four teams — Gryffindor, Hufflepuff, Ravenclaw, and Slytherin — collect points as each challenge ends.

## Run

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install --index-url https://pypi.org/simple -r requirements.txt
python app.py
```

Open [http://127.0.0.1:5000](http://127.0.0.1:5000).

Pick a challenge, then tap a point button on the house that won it. Scores are stored in `data/scores.db`, so a refresh keeps the cup. **Undo last** removes the newest award. **Reset cup** clears every house for a new party.

To show the board on a phone or TV on the same Wi-Fi:

```bash
HOST=0.0.0.0 python app.py
```

Then open `http://<this-computer-ip>:5000` on the other device. The page refreshes scores every few seconds.
