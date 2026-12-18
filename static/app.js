const CHALLENGE_KEY = "hp-score-challenge";

const leaderEl = document.getElementById("leader");
const winnerEl = document.getElementById("winner");
const statusEl = document.getElementById("status");
const feedEl = document.getElementById("feed");
const standingsEl = document.getElementById("standings");
const undoButton = document.getElementById("undo");
const hintEl = document.getElementById("active-challenge");

let selectedChallenge = "";
let busy = false;

function ordinal(n) {
  return `${n}.`;
}

function formatDelta(points) {
  const sign = points > 0 ? "+" : "−";
  return sign + Math.abs(points);
}

function ago(iso) {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return "";
  const seconds = Math.round((Date.now() - then.getTime()) / 1000);
  if (seconds < 15) return "épp most";
  if (seconds < 60) return `${seconds} mp`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} perce`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} órája`;
  return then.toLocaleString("hu-HU");
}

function rankMap(houses) {
  const sorted = [...houses].sort((a, b) => b.points - a.points);
  const ranks = {};
  sorted.forEach((house, index) => {
    if (index === 0) {
      ranks[house.slug] = 1;
    } else if (house.points === sorted[index - 1].points) {
      ranks[house.slug] = ranks[sorted[index - 1].slug];
    } else {
      ranks[house.slug] = index + 1;
    }
  });
  return ranks;
}

function setStatus(message, isError) {
  if (!statusEl) return;
  statusEl.textContent = message;
  statusEl.classList.toggle("error", Boolean(isError));
}

function syncChips() {
  if (!hintEl) return;
  document.querySelectorAll("[data-challenge]").forEach((chip) => {
    chip.setAttribute("aria-pressed", chip.dataset.challenge === selectedChallenge ? "true" : "false");
  });
  hintEl.textContent = selectedChallenge
    ? `„${selectedChallenge}” próba pontjai, hacsak a kártyán nincs saját megjegyzés.`
    : "Válassz próbát, vagy írj megjegyzést a ház kártyájára.";
}

function renderStandings(houses) {
  const positive = houses.map((house) => Math.max(0, house.points));
  const total = positive.reduce((sum, value) => sum + value, 0);
  const weights = positive.map((value) => (total === 0 ? 1 : value + total * 0.06));
  const weightTotal = weights.reduce((sum, value) => sum + value, 0);
  houses.forEach((house, index) => {
    const seg = standingsEl.querySelector(`[data-house="${house.slug}"]`);
    if (!seg) return;
    const share = (weights[index] / weightTotal) * 100;
    seg.style.width = `${share}%`;
    seg.querySelector("span").textContent = share >= 14 ? house.name : "";
    seg.title = `${house.name}: ${house.points}`;
  });
}

function renderFeed(events) {
  feedEl.replaceChildren();
  if (!events.length) {
    const item = document.createElement("li");
    item.className = "empty";
    item.textContent = "Még nincs pont. Válassz próbát, aztán adj egy háznak pontot.";
    feedEl.appendChild(item);
    return;
  }
  events.forEach((event) => {
    const item = document.createElement("li");
    const delta = document.createElement("span");
    delta.className = `delta ${event.points > 0 ? "up" : "down"}`;
    delta.textContent = formatDelta(event.points);
    const detail = document.createElement("span");
    detail.className = "detail";
    const name = document.createElement("strong");
    name.textContent = event.name;
    detail.append(name, document.createTextNode(event.reason ? ` · ${event.reason}` : " · Pont"));
    const time = document.createElement("time");
    time.dateTime = event.created_at;
    time.textContent = ago(event.created_at);
    item.append(delta, detail, time);
    feedEl.appendChild(item);
  });
}

const HOUSE_SPARKS = {
  gryffindor: ["#ffd56a", "#ff5a3c", "#fff4d2", "#ffb000"],
  hufflepuff: ["#ffe08a", "#fff8ea", "#ecb939", "#ff9f1c"],
  ravenclaw: ["#d5e6ff", "#7eb6ff", "#f3e2c2", "#ffffff"],
  slytherin: ["#d9ffe8", "#5dff9a", "#e7e7e7", "#9be7ff"],
};

const celebrationEl = document.getElementById("celebration");
const celebrationNameEl = document.getElementById("celebration-name");
const celebrationPointsEl = document.getElementById("celebration-points");
const fireworksEl = document.getElementById("fireworks");
let celebrationKey = "";
let celebrationDismissed = false;
let sparkLoop = 0;
let sparks = [];
let rockets = [];
let sparkColors = HOUSE_SPARKS.gryffindor;
let lastLaunch = 0;

function celebrationTitle(winners) {
  if (winners.length === 1) return winners[0].name;
  return winners.map((house) => house.name).join(" és ");
}

function resizeFireworks() {
  if (!fireworksEl) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  fireworksEl.width = Math.floor(fireworksEl.clientWidth * ratio);
  fireworksEl.height = Math.floor(fireworksEl.clientHeight * ratio);
  const ctx = fireworksEl.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  fireworksEl._ctx = ctx;
}

function burst(x, y) {
  const count = 140;
  for (let i = 0; i < count; i += 1) {
    const angle = (Math.PI * 2 * i) / count + Math.random() * 0.12;
    const speed = 2.2 + Math.random() * 7.5;
    sparks.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      life: 1,
      decay: 0.006 + Math.random() * 0.012,
      color: sparkColors[i % sparkColors.length],
      size: 2.4 + Math.random() * 4.2,
    });
  }
}

function tickFireworks(now) {
  if (!fireworksEl || celebrationEl.hidden) {
    sparkLoop = 0;
    return;
  }
  const ctx = fireworksEl._ctx;
  const width = fireworksEl.clientWidth;
  const height = fireworksEl.clientHeight;
  ctx.clearRect(0, 0, width, height);
  if (now - lastLaunch > 220) {
    lastLaunch = now;
    rockets.push({
      x: width * (0.12 + Math.random() * 0.76),
      y: height + 8,
      vx: (Math.random() - 0.5) * 1.4,
      vy: -(5.4 + Math.random() * 2.2),
      color: sparkColors[Math.floor(Math.random() * sparkColors.length)],
    });
  }
  rockets = rockets.filter((rocket) => {
    rocket.x += rocket.vx;
    rocket.y += rocket.vy;
    rocket.vy += 0.045;
    ctx.fillStyle = rocket.color;
    ctx.beginPath();
    ctx.arc(rocket.x, rocket.y, 2.6, 0, Math.PI * 2);
    ctx.fill();
    if (rocket.vy >= -2.8 || rocket.y < height * 0.38) {
      burst(rocket.x, rocket.y);
      return false;
    }
    return rocket.y < height + 20;
  });
  sparks = sparks.filter((spark) => {
    spark.x += spark.vx;
    spark.y += spark.vy;
    spark.vy += 0.038;
    spark.vx *= 0.992;
    spark.life -= spark.decay;
    if (spark.life <= 0) return false;
    ctx.fillStyle = spark.color;
    ctx.globalAlpha = spark.life * 0.45;
    ctx.beginPath();
    ctx.arc(spark.x, spark.y, spark.size * 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = spark.life;
    ctx.beginPath();
    ctx.arc(spark.x, spark.y, Math.max(1.4, spark.size * 0.55), 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    return true;
  });
  sparkLoop = requestAnimationFrame(tickFireworks);
}

function startFireworks(winners) {
  sparkColors = winners.flatMap((house) => HOUSE_SPARKS[house.slug] || ["#ffd56a", "#fff8ea"]);
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  resizeFireworks();
  if (!sparkLoop) {
    lastLaunch = 0;
    const width = fireworksEl.clientWidth;
    const height = fireworksEl.clientHeight;
    for (let i = 0; i < 6; i += 1) {
      burst(width * (0.12 + Math.random() * 0.76), height * (0.18 + Math.random() * 0.5));
    }
    sparkLoop = requestAnimationFrame(tickFireworks);
  }
}

function stopFireworks() {
  if (sparkLoop) cancelAnimationFrame(sparkLoop);
  sparkLoop = 0;
  sparks = [];
  rockets = [];
}

function paintCelebration(winners) {
  celebrationEl.hidden = false;
  celebrationEl.dataset.house = winners.length === 1 ? winners[0].slug : "";
  celebrationNameEl.setAttribute("aria-label", celebrationTitle(winners));
  celebrationNameEl.replaceChildren();
  [...celebrationTitle(winners)].forEach((char, index) => {
    const letter = document.createElement("span");
    letter.textContent = char === " " ? "\u00a0" : char;
    letter.style.animationDelay = `${index * 0.055}s`;
    celebrationNameEl.append(letter);
  });
  celebrationPointsEl.textContent = winners.length === 1
    ? `${winners[0].points} pont`
    : `Holtverseny, ${winners[0].points} pont`;
  startFireworks(winners);
}

function syncCelebration(winners) {
  if (!celebrationEl) return;
  const key = winners.map((house) => `${house.slug}:${house.points}`).join("|");
  if (!key) {
    celebrationKey = "";
    celebrationDismissed = false;
    celebrationEl.hidden = true;
    stopFireworks();
    return;
  }
  if (key !== celebrationKey) {
    celebrationKey = key;
    celebrationDismissed = false;
  }
  if (celebrationDismissed) return;
  if (celebrationEl.hidden) paintCelebration(winners);
}

window.addEventListener("resize", () => {
  if (celebrationEl && !celebrationEl.hidden) resizeFireworks();
});

const celebrationClose = document.getElementById("celebration-close");
if (celebrationClose) {
  celebrationClose.addEventListener("click", () => {
    celebrationDismissed = true;
    celebrationEl.hidden = true;
    stopFireworks();
  });
}

function render(board) {
  const houses = board.houses;
  const max = Math.max(...houses.map((house) => house.points));
  const leaders = houses.filter((house) => house.points === max);
  const allZero = houses.every((house) => house.points === 0);
  if (allZero) {
    leaderEl.textContent = "A kupa még üres.";
  } else if (leaders.length === 1) {
    leaderEl.textContent = `${leaders[0].name} vezet, ${leaders[0].points} ponttal.`;
  } else {
    leaderEl.textContent = `Holtverseny ${max} ponttal: ${leaders.map((house) => house.name).join(" és ")}.`;
  }

  const winners = board.finished ? board.winners || [] : [];
  const winnerSlugs = new Set(winners.map((house) => house.slug));
  if (winnerEl) {
    if (winners.length === 1) {
      winnerEl.hidden = false;
      winnerEl.textContent = `${winners[0].name} nyeri a házkupát, ${winners[0].points} ponttal.`;
    } else if (winners.length > 1) {
      winnerEl.hidden = false;
      winnerEl.textContent = `Holtverseny ${winners[0].points} ponttal: ${winners.map((house) => house.name).join(" és ")}.`;
    } else {
      winnerEl.hidden = true;
      winnerEl.textContent = "";
    }
  }
  syncCelebration(winners);

  const ranks = rankMap(houses);
  const maxPositive = Math.max(0, ...houses.map((house) => house.points));
  houses.forEach((house) => {
    const leading = !allZero && house.points === max;
    const champion = winnerSlugs.has(house.slug);
    const card = document.getElementById(`house-${house.slug}`);
    if (card) {
      card.classList.toggle("leading", leading);
      card.classList.toggle("champion", champion);
    }
    document.querySelectorAll(`.banner-score[data-house="${house.slug}"]`).forEach((node) => {
      node.classList.toggle("leading", leading);
      node.classList.toggle("champion", champion);
    });
    const placeLabel = champion
      ? "Győztes"
      : allZero
      ? "Döntetlen"
      : houses.filter((other) => other.points === house.points).length > 1
        ? `Holtverseny, ${ordinal(ranks[house.slug])}`
        : ordinal(ranks[house.slug]);
    document.querySelectorAll(`[data-rank][data-house="${house.slug}"]`).forEach((place) => {
      place.textContent = placeLabel;
    });
    document.querySelectorAll(`[data-score][data-house="${house.slug}"]`).forEach((scoreEl) => {
      scoreEl.textContent = String(house.points);
      scoreEl.classList.toggle("down", house.points < 0);
    });
    const lift = maxPositive <= 0 ? 0 : (Math.max(0, house.points) / maxPositive) * 100;
    document.querySelectorAll(`.banner-score[data-house="${house.slug}"]`).forEach((node) => {
      node.style.setProperty("--lift", `${lift}%`);
    });
    const resetControl = document.querySelector(`#house-${house.slug} [data-reset]`);
    if (resetControl) resetControl.disabled = house.points === 0;
  });

  renderStandings(houses);
  if (feedEl) renderFeed(board.events);
  if (undoButton) undoButton.disabled = board.events.length === 0;
}

function bump(slug) {
  document.querySelectorAll(`[data-score][data-house="${CSS.escape(slug)}"]`).forEach((score) => {
    score.classList.remove("bump");
    void score.offsetWidth;
    score.classList.add("bump");
  });
}

async function postJSON(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Nem sikerült elmenteni.");
  return data;
}

async function zeroHouse(form) {
  if (busy) return;
  const house = form.dataset.house;
  busy = true;
  try {
    const board = await postJSON("/api/reset-house", { house });
    render(board);
    bump(house);
    const houseName = board.houses.find((item) => item.slug === house)?.name || house;
    setStatus(`${houseName} pontja nulla. Az utolsó visszavonása visszaállítja.`);
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    busy = false;
  }
}

async function award(form, points) {
  if (busy) return;
  const house = form.dataset.house;
  const note = form.reason.value.trim();
  const reason = note || selectedChallenge;
  busy = true;
  try {
    const board = await postJSON("/api/points", { house, points, reason });
    form.reason.value = "";
    form.elements.custom.value = "";
    render(board);
    bump(house);
    const houseName = board.houses.find((item) => item.slug === house)?.name || house;
    setStatus(`${formatDelta(points)} pont ${houseName} háznak${reason ? `, ${reason}` : ""}.`);
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    busy = false;
  }
}

async function refresh() {
  if (busy) return;
  try {
    const response = await fetch("/api/scoreboard", { headers: { Accept: "application/json" } });
    if (!response.ok) return;
    render(await response.json());
  } catch {
    /* Keep the board already on screen. */
  }
}

const challengesEl = document.getElementById("challenges");
if (challengesEl) {
  challengesEl.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-challenge]");
    if (!chip) return;
    selectedChallenge = selectedChallenge === chip.dataset.challenge ? "" : chip.dataset.challenge;
    sessionStorage.setItem(CHALLENGE_KEY, selectedChallenge);
    syncChips();
  });
}

const housesEl = document.getElementById("houses");
if (housesEl) {
  housesEl.addEventListener("click", (event) => {
    const reset = event.target.closest("[data-reset]");
    if (reset) {
      zeroHouse(reset.closest("form"));
      return;
    }
    const button = event.target.closest("[data-points]");
    if (!button) return;
    const form = button.closest("form");
    award(form, Number(button.dataset.points));
  });

  housesEl.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.name === "reason") event.preventDefault();
  });

  housesEl.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    const raw = form.elements.custom.value.trim();
    if (raw === "") {
      setStatus("Írj be egy pontszámot, vagy koppints egy pontgombra.");
      form.elements.custom.focus();
      return;
    }
    const points = Number(raw);
    if (!Number.isInteger(points) || points === 0 || points < -500 || points > 500) {
      setStatus("Egész szám −500 és 500 között, a nulla nem lehet.", true);
      return;
    }
    award(form, points);
  });
}

if (undoButton) {
  undoButton.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    try {
      render(await postJSON("/api/undo"));
      setStatus("Az utolsó pontot visszavontam.");
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      busy = false;
    }
  });
}

const finishButton = document.getElementById("finish");
if (finishButton) {
  finishButton.addEventListener("click", async () => {
    if (busy) return;
    if (!window.confirm("A legtöbb pontot szerző ház nyeri a házkupát?")) return;
    busy = true;
    try {
      const board = await postJSON("/api/finish");
      render(board);
      const winners = board.winners || [];
      if (winners.length === 1) {
        setStatus(`${winners[0].name} nyeri a házkupát.`);
      } else {
        setStatus(`Holtverseny: ${winners.map((house) => house.name).join(" és ")}.`);
      }
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      busy = false;
    }
  });
}

const resetButton = document.getElementById("reset");
if (resetButton) {
  resetButton.addEventListener("click", async () => {
    if (busy) return;
    if (!window.confirm("Minden ház pontja nullázódjon, és törlődjön a ponttörténet?")) return;
    busy = true;
    try {
      render(await postJSON("/api/reset"));
      setStatus("A kupa üres.");
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      busy = false;
    }
  });
}

const storedChallenge = sessionStorage.getItem(CHALLENGE_KEY) || "";
if (storedChallenge && document.querySelector(`[data-challenge="${CSS.escape(storedChallenge)}"]`)) {
  selectedChallenge = storedChallenge;
}
syncChips();
render(JSON.parse(document.getElementById("initial-board").textContent));

setInterval(() => {
  document.querySelectorAll("#feed time[datetime]").forEach((node) => {
    node.textContent = ago(node.dateTime);
  });
}, 15000);

const theme = document.getElementById("theme");
const musicToggle = document.getElementById("music-toggle");

function setMusicPlaying(playing) {
  if (!musicToggle) return;
  musicToggle.setAttribute("aria-pressed", playing ? "true" : "false");
  musicToggle.textContent = playing ? "Csend" : "Zene";
}

async function startMusic() {
  if (!theme) return false;
  try {
    await theme.play();
    setMusicPlaying(true);
    return true;
  } catch {
    setMusicPlaying(false);
    return false;
  }
}

if (theme && musicToggle) {
  theme.loop = true;
  musicToggle.addEventListener("click", async () => {
    if (!theme.paused) {
      theme.pause();
      setMusicPlaying(false);
      return;
    }
    await startMusic();
  });
  startMusic().then((playing) => {
    if (playing) return;
    const resume = (event) => {
      if (event.target.closest("#music-toggle")) return;
      startMusic();
      document.removeEventListener("pointerdown", resume);
    };
    document.addEventListener("pointerdown", resume);
  });
}

if (document.body.hasAttribute("data-board-only")) {
  const updates = new EventSource("/api/events");
  updates.onmessage = (event) => {
    render(JSON.parse(event.data));
  };
} else {
  setInterval(() => {
    if (!document.hidden) refresh();
  }, 3000);
}
