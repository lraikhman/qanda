-- Profile photo from Microsoft Graph (a small data: URL), refreshed at each Microsoft sign-in. Null = show initials.
ALTER TABLE admin_users ADD COLUMN photo TEXT;
