export const schema = `
CREATE TABLE IF NOT EXISTS installation_secrets(id smallint PRIMARY KEY CHECK(id=1),secret text NOT NULL);
CREATE TABLE IF NOT EXISTS owner_account(id smallint PRIMARY KEY CHECK(id=1),username text NOT NULL,password_hash text NOT NULL,version integer NOT NULL DEFAULT 1);
ALTER TABLE owner_account ADD COLUMN IF NOT EXISTS language text CHECK(language IN ('en','nl','fr','de'));
ALTER TABLE owner_account ADD COLUMN IF NOT EXISTS library_view text NOT NULL DEFAULT 'list' CHECK(library_view IN ('list','posters'));
CREATE TABLE IF NOT EXISTS general_settings(id smallint PRIMARY KEY CHECK(id=1),data jsonb NOT NULL);

CREATE TABLE IF NOT EXISTS api_keys (
 id serial PRIMARY KEY,name text NOT NULL,key_hash text NOT NULL UNIQUE,prefix text NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY);
ALTER TABLE owner_account DROP CONSTRAINT IF EXISTS owner_account_id_check;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='owner_account' AND column_name='id' AND data_type='smallint') THEN
  ALTER TABLE owner_account ALTER COLUMN id TYPE integer;
 END IF;
END $$;
CREATE SEQUENCE IF NOT EXISTS account_id_seq START 2;
ALTER TABLE owner_account ALTER COLUMN id SET DEFAULT nextval('account_id_seq');
ALTER TABLE owner_account ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'admin' CHECK(role IN ('admin','user'));
ALTER TABLE owner_account ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true;
ALTER TABLE owner_account ADD COLUMN IF NOT EXISTS theme text NOT NULL DEFAULT 'system' CHECK(theme IN ('system','light','dark'));
CREATE TABLE IF NOT EXISTS oidc_identities (
 issuer text NOT NULL, subject text NOT NULL,
 user_id integer NOT NULL REFERENCES owner_account(id) ON DELETE CASCADE,
 PRIMARY KEY (issuer,subject), UNIQUE(issuer,user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS account_username ON owner_account(lower(username));
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS user_id integer NOT NULL DEFAULT 1 REFERENCES owner_account(id) ON DELETE CASCADE;
UPDATE owner_account SET theme=COALESCE((SELECT data->>'theme' FROM general_settings WHERE id=1),'system') WHERE id=1 AND NOT EXISTS(SELECT 1 FROM schema_migrations WHERE name='multiple-users-v1');
INSERT INTO schema_migrations(name) VALUES('multiple-users-v1') ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS spots (
  message_id text PRIMARY KEY,
  title text NOT NULL,
  poster text NOT NULL,
  category smallint NOT NULL CHECK (category BETWEEN 0 AND 3),
  subcategories text[] NOT NULL,
  tag text NOT NULL,
  size bigint NOT NULL CHECK (size >= 0),
  posted_at timestamptz NOT NULL,
  verification text NOT NULL CHECK (verification IN ('signature', 'hashcash')),
  search_document tsvector GENERATED ALWAYS AS
    (to_tsvector('simple', title || ' ' || poster || ' ' || tag)) STORED
);
ALTER TABLE spots ADD COLUMN IF NOT EXISTS poster_key text;
ALTER TABLE spots ADD COLUMN IF NOT EXISTS spotter_id text;
CREATE INDEX IF NOT EXISTS spots_poster_key ON spots(poster_key) WHERE poster_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS blocked_identities(user_id integer REFERENCES owner_account(id) ON DELETE CASCADE,poster_key text NOT NULL,spotter_id text NOT NULL,poster text NOT NULL,PRIMARY KEY(user_id,poster_key));
CREATE INDEX IF NOT EXISTS spots_recent ON spots (posted_at DESC, message_id DESC);
CREATE INDEX IF NOT EXISTS spots_category_recent ON spots (category, posted_at DESC, message_id DESC);
CREATE INDEX IF NOT EXISTS spots_search ON spots USING gin (search_document);
CREATE INDEX IF NOT EXISTS spots_subcategories ON spots USING gin (subcategories);
CREATE TABLE IF NOT EXISTS retrieval_state (
  group_name text PRIMARY KEY,
  last_article bigint NOT NULL CHECK (last_article >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE retrieval_state ADD COLUMN IF NOT EXISTS initial_since text;
CREATE TABLE IF NOT EXISTS nntp_settings (id smallint PRIMARY KEY CHECK (id=1), encrypted text NOT NULL);
CREATE TABLE IF NOT EXISTS retrieval_settings (
  id smallint PRIMARY KEY CHECK (id = 1),
  since text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS retention_settings(id smallint PRIMARY KEY CHECK(id=1),data jsonb NOT NULL,last_run timestamptz,last_spots integer NOT NULL DEFAULT 0,last_comments integer NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS cache_settings (id smallint PRIMARY KEY CHECK(id=1), data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS content_warming (
  message_id text PRIMARY KEY REFERENCES spots(message_id) ON DELETE CASCADE,
  completed boolean NOT NULL DEFAULT false,
  comment_offset integer NOT NULL DEFAULT 0,
  next_attempt timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS content_warming_due ON content_warming(next_attempt);
CREATE TABLE IF NOT EXISTS spot_details (
  message_id text PRIMARY KEY REFERENCES spots(message_id) ON DELETE CASCADE,
  data jsonb NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS spot_nzbs(message_id text PRIMARY KEY REFERENCES spots(message_id) ON DELETE CASCADE,data bytea NOT NULL,fetched_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS spot_images (
  message_id text PRIMARY KEY REFERENCES spots(message_id) ON DELETE CASCADE,
  content_type text NOT NULL,
  data bytea NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS comment_headers (
  message_id text PRIMARY KEY,
  spot_id text NOT NULL,
  posted_at timestamptz NOT NULL,
  rating smallint NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS comments_posted ON comment_headers(posted_at,message_id);
CREATE INDEX IF NOT EXISTS comments_spot ON comment_headers(spot_id, posted_at, message_id);
CREATE TABLE IF NOT EXISTS comment_bodies (
  message_id text PRIMARY KEY REFERENCES comment_headers(message_id) ON DELETE CASCADE,
  data jsonb,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE spot_details ADD COLUMN IF NOT EXISTS cache_bytes bigint GENERATED ALWAYS AS (coalesce(octet_length(data::text),0)) STORED;
ALTER TABLE spot_images ADD COLUMN IF NOT EXISTS cache_bytes bigint GENERATED ALWAYS AS (coalesce(octet_length(data),0)) STORED;
ALTER TABLE spot_nzbs ADD COLUMN IF NOT EXISTS cache_bytes bigint GENERATED ALWAYS AS (coalesce(octet_length(data),0)) STORED;
ALTER TABLE comment_bodies ADD COLUMN IF NOT EXISTS cache_bytes bigint GENERATED ALWAYS AS (coalesce(octet_length(data::text),0)) STORED;
CREATE TABLE IF NOT EXISTS metadata_settings(id smallint PRIMARY KEY CHECK(id=1),encrypted text NOT NULL);
CREATE TABLE IF NOT EXISTS user_download_settings(user_id integer PRIMARY KEY REFERENCES owner_account(id) ON DELETE CASCADE,encrypted text NOT NULL);
CREATE TABLE IF NOT EXISTS download_client_settings(id smallint PRIMARY KEY CHECK(id=1),encrypted text NOT NULL);

CREATE TABLE IF NOT EXISTS genre_labels(category smallint NOT NULL,code text NOT NULL,label text NOT NULL,PRIMARY KEY(category,code));
CREATE TABLE IF NOT EXISTS user_spot_state(
 user_id integer NOT NULL REFERENCES owner_account(id) ON DELETE CASCADE,
 message_id text NOT NULL REFERENCES spots(message_id) ON DELETE CASCADE,
 favorite boolean NOT NULL DEFAULT false,read boolean NOT NULL DEFAULT false,downloaded boolean NOT NULL DEFAULT false,
 PRIMARY KEY(user_id,message_id)
);
CREATE INDEX IF NOT EXISTS user_spot_favorites ON user_spot_state(message_id) WHERE favorite;
CREATE TABLE IF NOT EXISTS worker_status(id smallint PRIMARY KEY CHECK(id=1),status text NOT NULL,phase text,heartbeat timestamptz NOT NULL DEFAULT now());

ALTER TABLE user_spot_state ADD COLUMN IF NOT EXISTS downloaded_at timestamptz;
CREATE INDEX IF NOT EXISTS user_download_history ON user_spot_state(user_id,downloaded_at DESC NULLS LAST,message_id DESC) WHERE downloaded;
ALTER TABLE user_spot_state ADD COLUMN IF NOT EXISTS read_set_at timestamptz;
ALTER TABLE spots ADD COLUMN IF NOT EXISTS indexed_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS spots_indexed ON spots(indexed_at);
CREATE TABLE IF NOT EXISTS saved_filters(id serial PRIMARY KEY,user_id integer NOT NULL REFERENCES owner_account(id) ON DELETE CASCADE,name text NOT NULL,query jsonb NOT NULL);
CREATE INDEX IF NOT EXISTS saved_filters_owner ON saved_filters(user_id);
CREATE TABLE IF NOT EXISTS library_visits(user_id integer PRIMARY KEY REFERENCES owner_account(id) ON DELETE CASCADE,new_since timestamptz NOT NULL DEFAULT now(),last_active timestamptz NOT NULL DEFAULT now(),read_before timestamptz NOT NULL DEFAULT '-infinity');
CREATE TABLE IF NOT EXISTS blocked_posters(user_id integer REFERENCES owner_account(id) ON DELETE CASCADE,poster text NOT NULL,PRIMARY KEY(user_id,poster));
CREATE TABLE IF NOT EXISTS spot_reports(id serial PRIMARY KEY,user_id integer NOT NULL REFERENCES owner_account(id) ON DELETE CASCADE,message_id text NOT NULL REFERENCES spots(message_id) ON DELETE CASCADE,reason text NOT NULL,status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),created_at timestamptz NOT NULL DEFAULT now(),resolved_by integer REFERENCES owner_account(id),resolution text,UNIQUE(user_id,message_id));
CREATE INDEX IF NOT EXISTS reports_spot ON spot_reports(message_id);
CREATE INDEX IF NOT EXISTS reports_status ON spot_reports(status,created_at DESC);
CREATE TABLE IF NOT EXISTS moderated_spots(message_id text PRIMARY KEY REFERENCES spots(message_id) ON DELETE CASCADE,admin_id integer NOT NULL REFERENCES owner_account(id),created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS moderation_log(id bigserial PRIMARY KEY,report_id integer NOT NULL REFERENCES spot_reports(id) ON DELETE CASCADE,admin_id integer NOT NULL REFERENCES owner_account(id),action text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS posting_identities(
 user_id integer PRIMARY KEY REFERENCES owner_account(id) ON DELETE CASCADE,
 name text NOT NULL, encrypted text NOT NULL, spotter_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS posting_server_key(id smallint PRIMARY KEY CHECK(id=1),encrypted text NOT NULL);
CREATE TABLE IF NOT EXISTS posted_comments(
 user_id integer NOT NULL REFERENCES owner_account(id) ON DELETE CASCADE,
 request_id uuid NOT NULL, spot_id text NOT NULL, message_id text NOT NULL UNIQUE,
 body text NOT NULL, rating smallint NOT NULL, poster text NOT NULL,
 status text NOT NULL CHECK(status IN ('pending','accepted','rejected','unknown','failed')),
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,request_id));
CREATE INDEX IF NOT EXISTS posted_comments_user_time ON posted_comments(user_id,created_at DESC);
ALTER TABLE posted_comments ADD COLUMN IF NOT EXISTS nntp_code integer;
CREATE TABLE IF NOT EXISTS spot_publications(
 id uuid PRIMARY KEY,user_id integer NOT NULL REFERENCES owner_account(id) ON DELETE CASCADE,
 message_id text NOT NULL UNIQUE,title text NOT NULL,metadata jsonb NOT NULL,plan jsonb,
 status text NOT NULL CHECK(status IN ('prepared','sending','accepted','rejected','failed','unknown','discarded')),
 next_part integer NOT NULL DEFAULT 0,total_parts integer NOT NULL,nntp_code integer,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS spot_publications_owner ON spot_publications(user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS central_blocklist_settings(id smallint PRIMARY KEY CHECK(id=1),data jsonb NOT NULL,last_attempt timestamptz,last_success timestamptz,error text);
CREATE TABLE IF NOT EXISTS central_blocklist(poster_key text PRIMARY KEY,spotter_id text NOT NULL,name text NOT NULL);
CREATE TABLE IF NOT EXISTS central_blocklist_exceptions(poster_key text PRIMARY KEY);
CREATE TABLE IF NOT EXISTS usenet_reports(user_id integer NOT NULL REFERENCES owner_account(id) ON DELETE CASCADE,spot_id text NOT NULL,message_id text UNIQUE NOT NULL,reason text NOT NULL,article text,status text NOT NULL CHECK(status IN ('pending','accepted','rejected','unknown','failed')),nntp_code integer,created_at timestamptz NOT NULL DEFAULT now(),attempted_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,spot_id));

CREATE TABLE IF NOT EXISTS incoming_reports(message_id text PRIMARY KEY,spot_id text NOT NULL,reporter text NOT NULL,posted_at timestamptz NOT NULL);
CREATE INDEX IF NOT EXISTS incoming_reports_target ON incoming_reports(spot_id);
CREATE TABLE IF NOT EXISTS incoming_notices(message_id text PRIMARY KEY,spot_id text NOT NULL,command text NOT NULL,authority text NOT NULL CHECK(authority IN ('moderator','author')),poster_key text,posted_at timestamptz NOT NULL);
CREATE INDEX IF NOT EXISTS incoming_notices_target ON incoming_notices(spot_id);
CREATE TABLE IF NOT EXISTS notice_exceptions(spot_id text PRIMARY KEY,admin_id integer NOT NULL REFERENCES owner_account(id),updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS central_whitelist_settings(LIKE central_blocklist_settings INCLUDING ALL);
CREATE TABLE IF NOT EXISTS central_whitelist(LIKE central_blocklist INCLUDING ALL);
CREATE TABLE IF NOT EXISTS central_whitelist_exceptions(LIKE central_blocklist_exceptions INCLUDING ALL);
ALTER TABLE saved_filters ADD COLUMN IF NOT EXISTS notify boolean NOT NULL DEFAULT false;
ALTER TABLE saved_filters ADD COLUMN IF NOT EXISTS checked_at timestamptz NOT NULL DEFAULT now();
CREATE TABLE IF NOT EXISTS filter_notifications(id bigserial PRIMARY KEY,user_id integer NOT NULL REFERENCES owner_account(id) ON DELETE CASCADE,filter_id integer NOT NULL REFERENCES saved_filters(id) ON DELETE CASCADE,name text NOT NULL,query jsonb NOT NULL,matches integer NOT NULL,read boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS filter_notifications_owner ON filter_notifications(user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS security_groups(id serial PRIMARY KEY,name text NOT NULL,permissions text[] NOT NULL);
ALTER TABLE owner_account ADD COLUMN IF NOT EXISTS security_group integer REFERENCES security_groups(id);
ALTER TABLE owner_account ADD COLUMN IF NOT EXISTS custom_css text NOT NULL DEFAULT '';
ALTER TABLE spots DROP CONSTRAINT IF EXISTS spots_verification_check;
ALTER TABLE spots ADD CONSTRAINT spots_verification_check CHECK(verification IN ('signature','hashcash','legacy'));
CREATE TABLE IF NOT EXISTS spot_metadata(spot_id text NOT NULL REFERENCES spots(message_id) ON DELETE CASCADE,family text NOT NULL,provider text NOT NULL,external_id text NOT NULL,admin_id integer NOT NULL REFERENCES owner_account(id),updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(spot_id,family,provider));
CREATE INDEX IF NOT EXISTS spot_metadata_lookup ON spot_metadata(family,provider,external_id);
CREATE TABLE IF NOT EXISTS spot_withdrawals(user_id integer NOT NULL REFERENCES owner_account(id) ON DELETE CASCADE,spot_id text NOT NULL,message_id text UNIQUE NOT NULL,reason text NOT NULL,article text,status text NOT NULL CHECK(status IN ('pending','accepted','rejected','unknown','failed')),nntp_code integer,created_at timestamptz NOT NULL DEFAULT now(),attempted_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,spot_id));
CREATE TABLE IF NOT EXISTS smtp_settings(id smallint PRIMARY KEY CHECK(id=1),encrypted text NOT NULL);
CREATE TABLE IF NOT EXISTS notification_email(user_id integer PRIMARY KEY REFERENCES owner_account(id) ON DELETE CASCADE,enabled boolean NOT NULL DEFAULT false,email text NOT NULL);
ALTER TABLE filter_notifications ADD COLUMN IF NOT EXISTS mail_state text NOT NULL DEFAULT 'disabled';
ALTER TABLE filter_notifications ADD COLUMN IF NOT EXISTS mail_attempt timestamptz;
`;
