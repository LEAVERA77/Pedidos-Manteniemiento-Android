-- EXPERIMENTAL local solamente. No aplicar a Neon ni producción.
-- La tabla no contiene teléfonos, textos ni IDs de mensajes en claro.
-- No garantiza entrega, orden entre réplicas ni recuperación de efectos del bot.
CREATE TABLE IF NOT EXISTS public.baileys_tenant_response_outbox (
 tenant_id INTEGER NOT NULL REFERENCES public.clientes(id) ON DELETE RESTRICT,
 response_id BYTEA NOT NULL CHECK(octet_length(response_id)=32),
 payload_mac BYTEA NOT NULL CHECK(octet_length(payload_mac)=32),
 nonce BYTEA NOT NULL CHECK(octet_length(nonce)=12),
 ciphertext BYTEA NOT NULL CHECK(octet_length(ciphertext)>0 AND octet_length(ciphertext)<=32768),
 auth_tag BYTEA NOT NULL CHECK(octet_length(auth_tag)=16),
 state TEXT NOT NULL CHECK(state IN ('prepared','attempt_started','transport_returned')),
 attempt_token_mac BYTEA CHECK(attempt_token_mac IS NULL OR octet_length(attempt_token_mac)=32),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,response_id),
 CHECK ((state='prepared' AND attempt_token_mac IS NULL) OR
        (state IN ('attempt_started','transport_returned') AND attempt_token_mac IS NOT NULL))
);
REVOKE ALL ON public.baileys_tenant_response_outbox FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
  REVOKE ALL ON public.baileys_tenant_response_outbox FROM authenticated;
 END IF;
END $$;
