-- Measured style targets (author's decision, 9 Dec, from the Writing Style
-- Library's method): a source passage the author chose (their own chapters or
-- a pasted passage) is measured, and the ranges are saved here. Hanami gets
-- them as numbers; every draft and chapter review is measured against them
-- (free, deterministic). { source, measuredAt, sourceMetrics, ranges }.
ALTER TABLE books ADD COLUMN IF NOT EXISTS style_targets JSONB;
