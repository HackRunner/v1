-- Fix questions saved without a type by /dev/generate-and-store (before the fix).
-- Students are only served questions whose type matches, so these were never shown.
-- On 2026-12-03 there were 18 such rows. All have 4 options, a correct_answer of A-D,
-- an explanation and no short-answer `answer`, so they are MCQs.
-- Review, then run in the Supabase SQL editor. Not run by the app.

-- 1. Preview: should list 18 rows, all with 4 options and correct_answer A-D.
select id, topic, correct_answer, jsonb_array_length(to_jsonb(options)) as option_count, left(question, 80) as question
from questions
where type is null
order by topic;

-- 2. Fix. Only touches rows that really look like MCQs.
begin;

update questions
set type = 'mcq'
where type is null
  and options is not null
  and jsonb_array_length(to_jsonb(options)) = 4
  and correct_answer in ('A', 'B', 'C', 'D')
  and answer is null;
-- Expect: UPDATE 18

-- Optional: these rows also have no difficulty; the generator only makes beginner questions.
-- update questions set difficulty = 'beginner'
-- where difficulty is null and type = 'mcq';

commit;

-- 3. Check: should return 0.
select count(*) as still_untyped from questions where type is null;
