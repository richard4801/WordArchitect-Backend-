-- The voice studio (author's decision, 9 Dec): for a new book the author and
-- Claude work out the narrator's voice together and refine it until it is
-- exactly right. Claude's proposals must cite the reference library (the
-- backend checks each quote), Hanami auditions each version, and the author's
-- reactions are kept. The approved version becomes the book's style. See
-- CLAUDE.md "Voice Studio".
CREATE TABLE IF NOT EXISTS voice_bibles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  book_id UUID NOT NULL,
  -- The narrator this voice belongs to (one voice per POV character).
  narrator TEXT NOT NULL DEFAULT '',
  version INT NOT NULL,
  -- [{ n, rule, example, sources: [{ path, quote }] }]
  rules JSONB NOT NULL,
  summary TEXT,
  change_notes TEXT,
  -- 'draft' | 'approved' | 'superseded'
  status VARCHAR(20) NOT NULL DEFAULT 'draft',
  approved_words TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (book_id, narrator, version)
);
CREATE INDEX IF NOT EXISTS idx_voice_bibles_book ON voice_bibles (book_id, narrator, version DESC);

CREATE TABLE IF NOT EXISTS voice_auditions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voice_bible_id UUID NOT NULL REFERENCES voice_bibles(id) ON DELETE CASCADE,
  book_id UUID NOT NULL,
  scene TEXT NOT NULL,
  text TEXT NOT NULL,
  metrics JSONB,
  author_reaction TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_voice_auditions_bible ON voice_auditions (voice_bible_id, created_at);

-- A short approved passage in the voice, sent with every Hanami call for the
-- book as an example of rhythm and attitude (never of content).
ALTER TABLE books ADD COLUMN IF NOT EXISTS voice_anchor TEXT;
