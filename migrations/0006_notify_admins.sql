-- Extra admins who are emailed when someone submits (JSON list of admin_users ids). The creator is always emailed as well.
ALTER TABLE assessments ADD COLUMN notify_ids TEXT NOT NULL DEFAULT '[]';
