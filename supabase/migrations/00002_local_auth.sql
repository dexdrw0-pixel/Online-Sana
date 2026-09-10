-- 00002_local_auth.sql — sessions for the local API server
-- Stores opaque bearer tokens issued at login. The token is a 64-hex random
-- string; hash/verify + expiry live here. References app_users.id (created in
-- 00001_init.sql).

CREATE TABLE public.sessions (
    token text NOT NULL,
    user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT sessions_pkey PRIMARY KEY (token),
    CONSTRAINT sessions_user_id_fkey FOREIGN KEY (user_id)
        REFERENCES public.app_users(id) ON DELETE CASCADE
);

CREATE INDEX sessions_user_id_idx ON public.sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON public.sessions (expires_at);