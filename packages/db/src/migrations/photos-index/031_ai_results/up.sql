-- AI results (ai-integrations design §1, PXI-7, PXI-8): what a model read in a
-- photo or said about it, one row per photo, task and model, so that one
-- model's results can be deleted or made again without touching another's.
-- `photos_ai_text` is their full-text index, by the same `seq`, over lower-cased
-- text without accents. It is a trigram index because OCR runs words together
-- ("INVOICE4827"), so a search has to find a word inside another. FTS5 cannot
-- index a plain column, so `scope` holds the end of the library's id and every
-- search names it; rows are then read back by tenant and library as well.
-- No foreign key: deleting a photo must not wait for this table.
-- Written idempotently.
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_ai_result (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  id             TEXT NOT NULL UNIQUE CHECK (id LIKE 'air\_%' ESCAPE '\'),
  tenant_id      TEXT NOT NULL,
  library_id     TEXT NOT NULL,
  asset_id       TEXT NOT NULL,
  task           TEXT NOT NULL CHECK (task IN ('caption', 'ocr')),
  model_id       TEXT NOT NULL,
  connection_id  TEXT NOT NULL,
  body           TEXT NOT NULL,
  tags           TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags)),
  created_at     INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS photos_ai_result_one ON photos_ai_result (tenant_id, asset_id, task, model_id);
CREATE INDEX IF NOT EXISTS photos_ai_result_model ON photos_ai_result (tenant_id, library_id, task, model_id);

CREATE VIRTUAL TABLE IF NOT EXISTS photos_ai_text USING fts5(scope, body, tokenize = 'trigram');
