-- Experimental, no desplegar. Conserva HMACs; nunca texto, teléfono ni ID de WhatsApp en claro.
CREATE TABLE IF NOT EXISTS public.baileys_tenant_delivery_ledger (
 tenant_id INTEGER NOT NULL REFERENCES public.clientes(id) ON DELETE RESTRICT,
 event_hmac BYTEA NOT NULL CHECK(octet_length(event_hmac)=32),
 state TEXT NOT NULL CHECK(state IN ('claimed','transport_returned')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (tenant_id,event_hmac)
);
REVOKE ALL ON public.baileys_tenant_delivery_ledger FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
  REVOKE ALL ON public.baileys_tenant_delivery_ledger FROM authenticated;
 END IF;
END $$;
