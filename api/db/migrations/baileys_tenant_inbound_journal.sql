-- EXPERIMENTAL: solo ensayos locales; NO aplicar a Neon/producción.
-- El payload protobuf contiene datos personales y se almacena cifrado.
CREATE TABLE IF NOT EXISTS public.baileys_tenant_inbound_journal (
 tenant_id INTEGER NOT NULL REFERENCES public.clientes(id) ON DELETE RESTRICT,
 event_hmac BYTEA NOT NULL CHECK(octet_length(event_hmac)=32),
 nonce BYTEA NOT NULL CHECK(octet_length(nonce)=12),
 ciphertext BYTEA NOT NULL CHECK(octet_length(ciphertext)>0 AND octet_length(ciphertext)<=1048576),
 auth_tag BYTEA NOT NULL CHECK(octet_length(auth_tag)=16),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,event_hmac)
);
REVOKE ALL ON public.baileys_tenant_inbound_journal FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
  REVOKE ALL ON public.baileys_tenant_inbound_journal FROM authenticated;
 END IF;
END $$;
