import { noticeVisible } from "./incoming-moderation.js";
import { centralVisible } from "./central-blocklist.js";
// Shared by list queries and unread navigation counts. Aliases: s (spot),
// u (user state), v (visit); $1 is always the authenticated user ID.
export const readExpression =
  "(CASE WHEN u.read_set_at>coalesce(v.read_before,'-infinity') THEN u.read ELSE coalesce(u.read,false) OR s.indexed_at<=coalesce(v.read_before,'-infinity') END)";
export const adultExpression =
  "(s.category = 0 AND (s.subcategories @> ARRAY['z3']::text[] OR s.tag ~* '(^|[^a-z])(erotic|erotica|xxx|porn|porno|pornography|adult)([^a-z]|$)'))";
export const visibleConditions = [
  centralVisible("s"),
  noticeVisible("s"),
  "NOT EXISTS(SELECT 1 FROM blocked_identities b WHERE b.user_id=$1 AND b.poster_key=s.poster_key)",
  "NOT EXISTS(SELECT 1 FROM moderated_spots m WHERE m.message_id=s.message_id)",
  "NOT EXISTS(SELECT 1 FROM blocked_posters b WHERE b.user_id=$1 AND b.poster=lower(s.poster))",
  "s.title !~* '^(dispose|delete|remove)[[:space:]]+[^[:space:]<>]+@[^[:space:]<>]+'",
];
