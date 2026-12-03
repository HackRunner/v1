-- Normalise existing topic values to the form the app now stores:
-- lowercase, trimmed, single spaces ("Phishing Attack" -> "phishing attack").
-- Same rule as normalize_topic() in app/utils.py.
-- Only case and spacing change: "phishing" and "phishing attack" stay separate topics.
-- On 2026-12-03 this changes 41 of 62 questions and 1 of 4 feedback rows.
-- Optional: topic stats already group by the normalised topic in code.
-- Review, then run in the Supabase SQL editor. Not run by the app.

-- 1. Preview: old spelling -> new spelling, with row counts.
select 'questions' as tbl, topic as old_topic,
       lower(regexp_replace(btrim(topic), '\s+', ' ', 'g')) as new_topic, count(*)
from questions
where topic is distinct from lower(regexp_replace(btrim(topic), '\s+', ' ', 'g'))
group by topic
union all
select 'feedback', topic,
       lower(regexp_replace(btrim(topic), '\s+', ' ', 'g')), count(*)
from feedback
where topic is distinct from lower(regexp_replace(btrim(topic), '\s+', ' ', 'g'))
group by topic
order by 1, 2;

-- 2. Fix.
begin;

update questions
set topic = lower(regexp_replace(btrim(topic), '\s+', ' ', 'g'))
where topic is distinct from lower(regexp_replace(btrim(topic), '\s+', ' ', 'g'));
-- Expect: UPDATE 41

update feedback
set topic = lower(regexp_replace(btrim(topic), '\s+', ' ', 'g'))
where topic is distinct from lower(regexp_replace(btrim(topic), '\s+', ' ', 'g'));
-- Expect: UPDATE 1

commit;

-- 3. Check: both should return 0.
select
  (select count(*) from questions where topic is distinct from lower(regexp_replace(btrim(topic), '\s+', ' ', 'g'))) as questions_left,
  (select count(*) from feedback  where topic is distinct from lower(regexp_replace(btrim(topic), '\s+', ' ', 'g'))) as feedback_left;
