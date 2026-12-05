-- New-project setup (author's decision, 5 Dec): Claude creates a book and
-- sets it up by asking the author one question at a time (title, premise,
-- genre, POV, tense, heat, tone, chapter length, hard limits), then agrees a
-- writing style for the project with them, one decision at a time. See
-- CLAUDE.md "New Project Setup".

-- The project's agreed writing style. Injected into every Hanami call for
-- this book (replacing the writer's personal Writing Voice for this book) and
-- given to the reviewers as this book's style.
ALTER TABLE books ADD COLUMN IF NOT EXISTS style_guide TEXT;
-- Setup answers that have no column of their own (premise, POV characters,
-- heat level, tone, platform, chapter length).
ALTER TABLE books ADD COLUMN IF NOT EXISTS project_profile JSONB NOT NULL DEFAULT '{}';

-- One row per setup conversation. The backend holds the question order, so
-- the next question is only revealed once the current one is answered.
CREATE TABLE IF NOT EXISTS project_setups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  -- Null until the title is answered and the book is created.
  book_id UUID,
  step_index INT NOT NULL DEFAULT 0,
  -- [{ stepId, authorWords, values, skipped, at }]
  answers JSONB NOT NULL DEFAULT '[]',
  -- 'active' | 'done' | 'abandoned'
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_project_setups_user ON project_setups (user_id, updated_at DESC);
