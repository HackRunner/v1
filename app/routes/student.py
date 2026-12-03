from typing import Literal
import random

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.security import CurrentUser, ensure_self, get_current_user
from app.model import grade_short_answer
from app.utils import answer_only_repeats_question, normalize_topic

router = APIRouter()

import re

MAX_SHORT_ANSWER_WORDS = 20

def normalize_answer(text: str):

    text = text.lower().strip()

    text = re.sub(
        r"[^a-z0-9\s]",
        "",
        text
    )

    text = re.sub(
        r"\s+",
        " ",
        text
    )

    return text

# ─────────────────────────────────────────────
# 📥 Request Models
# ─────────────────────────────────────────────

class QuestionRequest(BaseModel):
    user_id: str | None = None  # optional; must be the logged-in user if sent
    topic: str
    question_type: str

class SubmitRequest(BaseModel):
    user_id: str | None = None  # optional; must be the logged-in user if sent
    question_id: str
    selected_answer: str


class FeedbackRequest(BaseModel):
    user_id: str | None = None  # optional; must be the logged-in user if sent
    topic: str
    feedback: str


class JoinClassRequest(BaseModel):
    user_id: str | None = None  # optional; must be the logged-in user if sent
    class_code: str


# ─────────────────────────────────────────────
# 🧠 Get Question
# ─────────────────────────────────────────────

@router.post("/question")
def get_question(req: QuestionRequest, user: CurrentUser = Depends(get_current_user)):
    ensure_self(user, req.user_id)
    supabase = user.db
    try:
        # 1. Fetch questions from DB (NO LLM)
        res = supabase.table("questions") \
            .select("*") \
            .ilike("topic", f"%{normalize_topic(req.topic)}%") \
            .eq("type", req.question_type) \
            .execute()

        if not res.data:
            raise HTTPException(status_code=404, detail="No questions found for this topic")

        # 2. Get attempted questions (NO REPEAT)
        attempted = supabase.table("attempts") \
            .select("question_id") \
            .eq("student_id", user.id) \
            .execute()

        attempted_ids = [a["question_id"] for a in attempted.data]

        # 3. Filter unseen questions
        available = [q for q in res.data if q["id"] not in attempted_ids]

        if not available:
            raise HTTPException(status_code=404, detail="No new questions left")

        q = random.choice(available)

        return {
            "question_id": q["id"],
            "type": q["type"],
            "question": q["question"],
            "options": q.get("options"),
        }

    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to fetch question")


# ─────────────────────────────────────────────
# 📤 Submit Answer
# ─────────────────────────────────────────────

@router.post("/submit")
def submit_answer(req: SubmitRequest, user: CurrentUser = Depends(get_current_user)):
    ensure_self(user, req.user_id)
    supabase = user.db
    try:
        q = supabase.table("questions") \
            .select("*") \
            .eq("id", req.question_id) \
            .execute()
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to fetch question")

    if not q.data:
        raise HTTPException(status_code=404, detail="Question not found")

    question = q.data[0]
    question_type = (
        question["type"]
        .strip()
        .lower()
    )

    graded_by = None
    grading_reason = None

    if question_type == "mcq":
        correct_answer = (
            question["correct_answer"]
        )

        is_correct = (
            req.selected_answer
            .strip()
            .upper()
            ==
            correct_answer
            .strip()
            .upper()
        )

    elif question_type == "short_answer":
        correct_answer = (
            question.get("answer")
        )

        if not correct_answer:
            raise HTTPException(
                status_code=500,
                detail="Question answer missing"
            )

        user_answer = normalize_answer(
            req.selected_answer
        )

        expected_answer = normalize_answer(
            correct_answer
        )

        # 1. Fast path: exact match after normalisation, no model call.
        is_correct = (
            user_answer
            ==
            expected_answer
        )

        if is_correct:
            graded_by = "exact_match"
            grading_reason = "Your answer matches the expected answer."

        # 2. Long answers are rejected without calling the model.
        elif len(req.selected_answer.split()) > MAX_SHORT_ANSWER_WORDS:
            graded_by = "length_limit"
            grading_reason = (
                f"Answers longer than {MAX_SHORT_ANSWER_WORDS} words "
                "are not accepted. Keep it short."
            )

        # 3. Answers that only repeat the question's words are not answers.
        elif answer_only_repeats_question(question["question"], correct_answer, req.selected_answer):
            graded_by = "repeats_question"
            grading_reason = (
                "Your answer only repeats words from the question, "
                "so it doesn't answer it."
            )

        # 4. Semantic grading with the local model.
        else:
            verdict = grade_short_answer(
                question["question"],
                correct_answer,
                req.selected_answer
            )

            if verdict is None:
                # Ollama unreachable or timed out: keep the exact-match result.
                graded_by = "exact_match_fallback"
                grading_reason = (
                    "The AI grader is unavailable, so your answer was "
                    "checked by exact match only."
                )
            else:
                graded_by = "ai"
                is_correct = verdict["correct"]
                grading_reason = verdict["reason"]

    else:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported question type: {question_type}"
        )

    try:
        attempt_data = {
            "student_id": user.id,
            "question_id": req.question_id,
            "is_correct": is_correct
        }

        if question_type == "mcq":
            attempt_data["selected_answer"] = req.selected_answer

        elif question_type == "short_answer":
            attempt_data["text_answer"] = req.selected_answer

        supabase.table("attempts").insert(attempt_data).execute()

    except Exception:
        raise HTTPException(status_code=500, detail="Failed to store attempt")

    return {
        "type": question_type,
        "correct": is_correct,
        "correct_answer": correct_answer,
        "your_answer": req.selected_answer,
        "explanation": question["explanation"],
        "graded_by": graded_by,
        "grading_reason": grading_reason
    }


# ─────────────────────────────────────────────
# 🚨 Feedback
# ─────────────────────────────────────────────

@router.post("/feedback")
def give_feedback(req: FeedbackRequest, user: CurrentUser = Depends(get_current_user)):
    ensure_self(user, req.user_id)
    supabase = user.db
    try:
        supabase.table("feedback").insert({
            "student_id": user.id,
            "topic": normalize_topic(req.topic),
            "feedback": req.feedback
        }).execute()

        return {"message": "Feedback stored successfully"}

    except Exception:
        raise HTTPException(status_code=500, detail="Failed to store feedback")


# ─────────────────────────────────────────────
# 🔗 Join Class via Code
# ─────────────────────────────────────────────

@router.post("/join-class")
def join_class(req: JoinClassRequest, user: CurrentUser = Depends(get_current_user)):
    ensure_self(user, req.user_id)
    supabase = user.db
    try:
        teacher = supabase.table("users") \
            .select("id") \
            .eq("class_code", req.class_code) \
            .execute()

        if not teacher.data:
            raise HTTPException(status_code=404, detail="Invalid class code")

        teacher_id = teacher.data[0]["id"]

        existing = supabase.table("teacher_students") \
            .select("*") \
            .eq("teacher_id", teacher_id) \
            .eq("student_id", user.id) \
            .execute()

        if existing.data:
            return {"message": "Already joined"}

        supabase.table("teacher_students").insert({
            "teacher_id": teacher_id,
            "student_id": user.id
        }).execute()

        return {"message": "Joined class successfully", "teacher_id": teacher_id}

    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=500, detail="Join failed")


# ─────────────────────────────────────────────
# 📊 Student Stats (WITH NAME)
# ─────────────────────────────────────────────

@router.get("/stats/{user_id}")
def get_stats(user_id: str, user: CurrentUser = Depends(get_current_user)):
    ensure_self(user, user_id)
    supabase = user.db
    try:
        attempts = supabase.table("attempts") \
            .select("*") \
            .eq("student_id", user_id) \
            .execute()

        data = attempts.data

        total = len(data)
        correct = sum(1 for a in data if a["is_correct"])
        accuracy = (correct / total * 100) if total else 0

        user = supabase.table("users") \
            .select("name") \
            .eq("id", user_id) \
            .execute()

        name = user.data[0]["name"] if user.data else "Unknown"

        return {
            "student_id": user_id,
            "name": name,
            "total_attempts": total,
            "correct_answers": correct,
            "accuracy": round(accuracy, 2)
        }

    except Exception:
        raise HTTPException(status_code=500, detail="Failed to fetch stats")


# ─────────────────────────────────────────────
# 🗺️ Topic progress (for the 3D topic map)
# ─────────────────────────────────────────────

@router.get("/topic-progress")
def topic_progress(user: CurrentUser = Depends(get_current_user)):
    """
    Per stored topic, for the logged-in user: questions in the bank, questions not
    yet attempted (what Practice can still serve), attempts and correct answers.
    Only typed questions count, because untyped rows are never served.
    """
    supabase = user.db
    try:
        questions = supabase.table("questions").select("id,topic,type").execute().data
        attempts = supabase.table("attempts") \
            .select("question_id,is_correct") \
            .eq("student_id", user.id) \
            .execute().data
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to fetch topic progress")

    topic_of = {}
    progress = {}
    for q in questions:
        topic = normalize_topic(q.get("topic"))
        if not topic or q.get("type") not in ("mcq", "short_answer"):
            continue
        topic_of[q["id"]] = topic
        entry = progress.setdefault(topic, {"questions": 0, "unseen": 0, "attempts": 0, "correct": 0})
        entry["questions"] += 1

    attempted = set()
    for a in attempts:
        attempted.add(a["question_id"])
        topic = topic_of.get(a["question_id"])
        if topic:
            progress[topic]["attempts"] += 1
            progress[topic]["correct"] += 1 if a["is_correct"] else 0

    for qid, topic in topic_of.items():
        if qid not in attempted:
            progress[topic]["unseen"] += 1

    return progress
