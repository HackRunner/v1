# HackRunner

HackRunner is a cybersecurity learning and assessment platform. Students practise beginner questions that a local AI model writes and grades. Teachers use class codes to follow their class's progress.

## Features

- **AI question generation with self-checking.** Developers bulk-generate multiple-choice and short-answer questions on any topic. Before a question is saved, it goes through four checks:
  - Rule-based validators.
  - A near-duplicate check against the topic's existing questions.
  - An acronym check.
  - A second model call that answers the question itself and rejects it if it disagrees.
- **AI short-answer grading with injection protection.** An exact match is accepted straight away. Answers over 20 words, or answers that only repeat the question, are rejected without calling the model. Everything else is judged by the model, which tells the student why. The student's answer is treated as untrusted data: it is cleaned, quoted, and the prompt tells the model never to follow instructions inside it.
- **Class codes.** Each teacher gets a 6-character code at signup, with a copy button, and students join a class with it.
- **Teacher stats.** Students, leaderboard, per-topic accuracy, per-student detail and student feedback. Click a student in the Students list or on the Leaderboard, or pick one from the Student detail list, to see their results; nobody needs to know a user ID.
- **3D topic network.** A rotating network of the six topics around a "HackRunner" shield:
  - Drag to rotate; zoom with Ctrl + scroll or a pinch.
  - Hovering a node shows how many questions are available.
  - On the student dashboard, clicking a node loads a question on that topic.
  - A ring marks topics a student has mastered: at least 70% correct over at least 3 answers.
- **"Defend the network" mini-game.** Optional and calm. Click the coral threats as they drift toward a node to block them and get a short security tip for that topic. There is no fail state, and it can be paused.
- **Light animations.** Cards fade in, tabs slide, numbers count up, the result check draws in when an answer is right, and a shimmer with "AI is thinking…" shows while answers are graded or questions generated. They are short, CSS-based and switched off when the system asks for reduced motion.
- **Developer console.** Generation stats, all, rejected and warning logs, bulk generation and student feedback.

## Tech stack

| Part | Technology |
|---|---|
| Backend API | [FastAPI](https://fastapi.tiangolo.com), served by uvicorn |
| Auth and database | [Supabase](https://supabase.com) (Auth + Postgres through PostgREST) |
| AI model | [Ollama](https://ollama.com) running `qwen2.5:7b` locally |
| Frontend | One HTML page with plain JavaScript, plus [three.js](https://threejs.org) 0.187.0 for the 3D network |

Everything the page needs (three.js, fonts, CSS) is served from `static/`. Nothing is loaded from a CDN.

## Requirements

- **Python 3.11 or newer.** The pinned FastAPI and Supabase packages need 3.11+; installs were tested on 3.11 and 3.12.
- **Ollama** running on the same machine, with the model pulled:
  ```
  ollama pull qwen2.5:7b
  ```
- **A Supabase project**, with:
  - The tables described under [Database](#database).
  - Its project URL and **anon (public)** key.
  - **Asymmetric JWT signing keys** (ES256 or RS256). The server checks tokens against the project's public JWKS keys. A project that still signs with the legacy shared secret (HS256) will reject every request with 401.

## Setup

### Windows (PowerShell)

```powershell
git clone https://github.com/HackRunner/v1.git hackrunner
cd hackrunner
py -3.12 -m venv .venv          # or py -3.11
.\.venv\Scripts\python -m pip install -r requirements.txt
Copy-Item .env.example .env
notepad .env                     # fill in the values below
```

### macOS / Linux

```bash
git clone https://github.com/HackRunner/v1.git hackrunner
cd hackrunner
python3 -m venv .venv            # python3 must be 3.11 or newer
.venv/bin/python -m pip install -r requirements.txt
cp .env.example .env
nano .env                        # fill in the values below
```

### Environment variables (`.env`)

| Variable | Required | What it is |
|---|---|---|
| `SUPABASE_URL` | yes | Your project URL, `https://<project-ref>.supabase.co` (Supabase → Project Settings → API). |
| `SUPABASE_KEY` | yes | The project's **anon / public** key from the same page. Never use the `service_role` key here: the server acts as each logged-in user, so database rules (RLS) still apply. |
| `OLLAMA_URL` | no | Ollama's generate endpoint. Default: `http://127.0.0.1:11434/api/generate`. Use `127.0.0.1`, not `localhost`: on Windows, `localhost` adds about 2 s to every call. |
| `OLLAMA_MODEL` | no | The model that writes and self-checks questions. Default: `qwen2.5:7b`. |
| `OLLAMA_GRADER_MODEL` | no | The model that grades short answers. Default: the same as `OLLAMA_MODEL`. Before switching, test the new model on real answers: `qwen2.5:3b` was tried and marked a correct answer wrong. |

Leave an optional variable empty to use its default. `.env` is in `.gitignore`; never commit it.

## Running it

Start Ollama first (the Ollama app, or `ollama serve`). Then start the server **from the repo root**: the app writes `logs/mcq_logs.jsonl` relative to the folder it starts in.

```powershell
# Windows
.\.venv\Scripts\uvicorn app.main:app --reload --port 8000
```
```bash
# macOS / Linux
.venv/bin/uvicorn app.main:app --reload --port 8000
```

Then open **http://127.0.0.1:8000**.

- **Use `127.0.0.1`, not `localhost`, on Windows.** Windows tries IPv6 first for `localhost`, and the server only listens on IPv4. Every request then waits for that to fail: a login takes about 9 s instead of about 2 s.
- **Keep port 8000.** CORS only allows `http://127.0.0.1:8000` and `http://localhost:8000`.
- **Open the page through the server**, not as a file. It calls the API on the address it was loaded from.
- **API docs:** http://127.0.0.1:8000/docs
- **Check that Ollama is up:** `Invoke-RestMethod http://127.0.0.1:11434/api/tags` (Windows) or `curl http://127.0.0.1:11434/api/tags` (macOS / Linux).

### When auto-reload hangs

With `--reload`, the server restarts by itself about a second after you save a Python file. On Windows this only works when the server runs in its own terminal window. Started in the background, with redirected output or from some IDE task runners, a reload can hang: the log says `Reloading...` and the old code keeps running. In those setups, leave out `--reload` and restart by hand.

To restart, press **Ctrl+C** in the server window and run the start command again. If the new server can't start because port 8000 is still in use (`[Errno 10048]` on Windows, `Address already in use` elsewhere), stop the old one:

```powershell
# Windows: kill the old server and its worker process
taskkill /F /T /PID (Get-NetTCPConnection -LocalPort 8000 -State Listen).OwningProcess
```
```bash
# macOS / Linux
kill $(lsof -ti tcp:8000)
```

## Using it

1. **Sign up** as a student, teacher or developer. If email confirmation is on in your Supabase project, confirm the email before logging in.
2. **Developer → Bulk generate:** pick a topic, a count (up to 20) and a question type. Expect roughly 10–30 s per question and some rejections; Stats and Rejected show the reasons.
3. **Teacher:** your class code is shown at the top of the dashboard. Copy it with the **Copy** button and share it with your students.
4. **Student → Join class:** enter the code. Then practise in **Practice**, either by typing a topic or by clicking a node in the 3D network. Questions you have already answered aren't shown again.
5. **Teacher:** the Students, Leaderboard, Topic stats, Student detail and Feedback tabs show the class's results. Each tab loads by itself when opened; **↻ Refresh** reloads it. Click a student (or choose one under Student detail) to see their attempts and accuracy.

### Auth in short

- `/auth/login` returns a Supabase access token. Every other API route needs it as `Authorization: Bearer <token>`; the page sends it for you.
- **Who you are** comes only from the verified token. A `user_id` sent by the browser must match it, or the request gets 403.
- **Database access:** each request uses a database client that acts as that user.
- **Roles:**
  - Student routes are open to any logged-in user.
  - `/teacher/*` is for teachers (their own class only) and developers.
  - `/dev/*` is for developers only.

## Database

HackRunner uses five tables in the Supabase project. The repo does **not** include a script that creates them: they must already exist. The columns the code reads and writes are:

| Table | Columns used |
|---|---|
| `users` | `id` (the Supabase auth user id), `email`, `role` (`student` / `teacher` / `developer`), `name`, `class_code` |
| `questions` | `id`, `type` (`mcq` / `short_answer`), `difficulty`, `topic`, `question`, `options` (JSON array, MCQ only), `correct_answer` (A–D, MCQ only), `answer` (short answer only), `explanation` |
| `attempts` | `id`, `student_id`, `question_id`, `is_correct`, `selected_answer` (MCQ), `text_answer` (short answer) |
| `feedback` | `id`, `student_id`, `topic`, `feedback`, `created_at` |
| `teacher_students` | `teacher_id`, `student_id` |

To see the column types in your project, run this read-only query in the Supabase SQL editor:

```sql
select table_name, column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and table_name in ('users','questions','attempts','feedback','teacher_students')
order by table_name, ordinal_position;
```

### One-off SQL fixes in `supabase/`

The app never runs these files. Each one starts with a read-only preview query; run that first, check the result, then run the fix in the Supabase SQL editor. Each fix only needs to run once per database.

| File | What it fixes | When to run it |
|---|---|---|
| `supabase/fix_untyped_questions.sql` | Older versions of `/dev/generate-and-store` saved MCQs without a `type`, and students are never served untyped questions. The fix sets `type = 'mcq'` on rows that clearly are MCQs. | If `select count(*) from questions where type is null;` returns more than 0. |
| `supabase/normalize_topics.sql` | Older rows store topics with mixed case or spacing (`Phishing`, `phishing`). New rows are stored lowercase and trimmed. The fix rewrites old `questions` and `feedback` topics the same way. | Optional, cosmetic. Practice and stats already match topics case-insensitively. Run it if you want the stored data tidy. |

## Project structure

```
app/
  main.py              FastAPI app: CORS, routers, /static, serves the page at /
  routes/
    auth.py            /auth/signup, /auth/login (class code created for teachers)
    student.py         question, submit (grading), feedback, join-class, stats, topic-progress
    teacher.py         students, leaderboard, student detail, topic stats, feedback
    dev.py             bulk generation with self-check, logs, stats, feedback (developers only)
  model.py             Ollama calls: question generation, self-check, short-answer grader
  utils.py             validators, near-duplicate and acronym checks, topic normalising
  security.py          token check (Supabase JWKS), current user, role checks
  supabase_client.py   per-user database clients
  logger.py            generation log written to logs/mcq_logs.jsonl
templates/index.html   the whole UI (one page)
static/
  css/app.css          styles
  js/topic-scene.js    3D topic network and mini-game
  vendor/three-0.187.0/  three.js, served locally
  fonts/               Inter and Space Grotesk, served locally
supabase/              one-off SQL fixes (see above)
requirements.txt       pinned Python dependencies
.env.example           template for .env
```

## Known limitations

- **GPU memory.**
  - Every Ollama request asks Ollama to keep the model loaded for 30 minutes after its last use, so `qwen2.5:7b` holds about 5 GB of GPU/RAM during that time.
  - The 3D scene shares that GPU, so it is kept light: 30 fps cap, pixel ratio of at most 1.5. It pauses when the tab is hidden or the scene is scrolled off-screen.
  - With reduced motion, the scene shows a still picture. Without WebGL, it shows a flat drawing instead.
- **Cold starts and timings.**
  - The first model call after the model has been unloaded takes about 18 s.
  - A short-answer grade takes about 2 s, or about 9 s right after a question generation.
  - Generating a question, including its self-check, takes roughly 10–30 s.
- **Grader fallback.** If Ollama is down or takes longer than 20 s, short answers are graded by exact match only, and the student is told so.
- **Duplicate check is text-based.** The same fact asked in different words can still get through, so review generated questions now and then (Developer → Rejected shows what was caught).
- **Sessions last 1 hour.** That is the lifetime of a Supabase access token. Tokens aren't refreshed, so after an hour the next action returns you to the login screen.
- **Anyone can sign up with any role, including developer.** Restrict signups in Supabase, or add a check, before exposing the app beyond a trusted group.
- **Role changes take up to 5 minutes.** The server caches each user's role for that long.
- **Sign-in rate limit.** Supabase limits sign-ins per IP address. After many logins in a few minutes (for example from test scripts), login answers "Too many login attempts" for a few minutes.
- **API-only developer routes.** Three `/dev` routes exist in the API but have no button in the UI:
  - `/dev/regenerate` and `/dev/generate-short-answer` return one raw generated question for inspection and save nothing.
  - `/dev/generate-and-store` saves checked MCQs, like Bulk generate does for MCQs.

## License

MIT; see [LICENSE](LICENSE). three.js and the fonts keep their own licenses in `static/vendor/` and `static/fonts/`.
