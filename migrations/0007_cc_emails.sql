-- People copied (Cc) on invitation and reminder emails without becoming respondents (JSON list of addresses).
ALTER TABLE assessments ADD COLUMN cc_emails TEXT NOT NULL DEFAULT '[]';
