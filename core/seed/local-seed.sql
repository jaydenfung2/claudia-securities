-- Local development only. Apply with: npm run db:seed:local (always --local).
INSERT OR IGNORE INTO users (user_id, email, username, initials, role, active)
VALUES ('user_jayden', 'jaydenfung1@gmail.com', 'jayden', 'JF', 'admin', 1);
