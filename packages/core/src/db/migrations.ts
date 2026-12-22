// The SQLite schema, shared by every app so their databases stay alike (and a later sync stays
// possible). Each app runs these with its own driver.

/** Applied in order; `PRAGMA user_version` records how many have run. Append, never edit. */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE history (
    id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    mode TEXT NOT NULL,
    raw_text TEXT NOT NULL,
    text TEXT NOT NULL,
    app TEXT,
    bundle_id TEXT,
    duration_ms INTEGER NOT NULL,
    word_count INTEGER NOT NULL,
    language TEXT,
    status TEXT NOT NULL,
    warning TEXT
  );
  CREATE INDEX history_created_at ON history (created_at DESC);

  CREATE TABLE dictionary (
    id TEXT PRIMARY KEY,
    phrase TEXT NOT NULL UNIQUE COLLATE NOCASE,
    replace_with TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE snippets (
    id TEXT PRIMARY KEY,
    trigger TEXT NOT NULL UNIQUE COLLATE NOCASE,
    expansion TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE notes (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  `,
  `
  CREATE TABLE folders (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE meetings (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    status TEXT NOT NULL,
    folder_id TEXT REFERENCES folders (id) ON DELETE SET NULL,
    calendar_event_id TEXT,
    participants TEXT NOT NULL DEFAULT '[]',
    user_notes TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    error TEXT,
    pinned INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX meetings_started_at ON meetings (started_at DESC);

  CREATE TABLE meeting_segments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    meeting_id TEXT NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
    speaker TEXT NOT NULL,
    start_ms INTEGER NOT NULL,
    end_ms INTEGER NOT NULL,
    text TEXT NOT NULL
  );
  CREATE INDEX meeting_segments_order ON meeting_segments (meeting_id, start_ms);

  CREATE VIRTUAL TABLE meeting_search USING fts5 (meeting_id UNINDEXED, title, body);

  CREATE TABLE todos (
    id TEXT PRIMARY KEY,
    text TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    meeting_id TEXT REFERENCES meetings (id) ON DELETE SET NULL,
    owner TEXT,
    created_at INTEGER NOT NULL,
    completed_at INTEGER
  );

  CREATE TABLE chat_messages (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX chat_messages_thread ON chat_messages (thread_id, created_at);
  `,
  `
  CREATE TABLE people (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX people_email ON people (email) WHERE email IS NOT NULL;

  CREATE TABLE meeting_speakers (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
    channel TEXT NOT NULL,
    label TEXT NOT NULL,
    person_id TEXT REFERENCES people (id) ON DELETE SET NULL,
    name_source TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX meeting_speakers_meeting ON meeting_speakers (meeting_id);

  ALTER TABLE meeting_segments ADD COLUMN speaker_id TEXT REFERENCES meeting_speakers (id) ON DELETE SET NULL;
  ALTER TABLE meetings ADD COLUMN import_source TEXT;
  ALTER TABLE meetings ADD COLUMN import_id TEXT;
  CREATE UNIQUE INDEX meetings_import ON meetings (import_source, import_id) WHERE import_id IS NOT NULL;
  `,
  `
  CREATE TABLE links (
    url TEXT PRIMARY KEY,
    domain TEXT NOT NULL,
    title TEXT,
    title_source TEXT,
    first_copied_at INTEGER NOT NULL,
    last_copied_at INTEGER NOT NULL,
    copy_count INTEGER NOT NULL DEFAULT 1,
    pinned INTEGER NOT NULL DEFAULT 0,
    lookup_status TEXT
  );
  CREATE INDEX links_last_copied ON links (last_copied_at DESC);
  `,
  `
  CREATE TABLE writing_samples (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    text TEXT NOT NULL,
    word_count INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX writing_samples_scope ON writing_samples (scope, created_at);

  ALTER TABLE history ADD COLUMN detected_style TEXT;
  `,
  `
  ALTER TABLE history ADD COLUMN transcribed_by TEXT;
  `,
  // Live meeting translation: the translated line, the language it was put into, and the
  // language it was spoken in. See `translationStatus` in the meetings module for how they combine.
  `
  ALTER TABLE meeting_segments ADD COLUMN translation TEXT;
  ALTER TABLE meeting_segments ADD COLUMN translation_language TEXT;
  ALTER TABLE meeting_segments ADD COLUMN source_language TEXT;
  `,
  // Speaker identification: what the meeting app showed as talking while a call was recorded,
  // how separating the voices went, the names the notes were written with, and the voice clips
  // people chose to keep.
  `
  CREATE TABLE speaker_observations (
    meeting_id TEXT NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
    at_ms INTEGER NOT NULL,
    speaking TEXT NOT NULL,
    self TEXT
  );
  CREATE INDEX speaker_observations_meeting ON speaker_observations (meeting_id, at_ms);

  ALTER TABLE meetings ADD COLUMN speaker_status TEXT;
  ALTER TABLE meetings ADD COLUMN speaker_message TEXT;
  ALTER TABLE meetings ADD COLUMN notes_names TEXT;

  CREATE TABLE voice_clips (
    person_id TEXT PRIMARY KEY REFERENCES people (id) ON DELETE CASCADE,
    file TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    meeting_id TEXT REFERENCES meetings (id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  );
  `,
  // A dictation that could not be transcribed keeps its recording, to be tried again; this is
  // where that file is, relative to the app's data folder. Empty for everything else.
  `
  ALTER TABLE history ADD COLUMN audio_path TEXT;
  `,
]
