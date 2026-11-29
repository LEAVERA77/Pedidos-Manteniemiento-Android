-- EXPERIMENTAL: ejecutar solo en PostgreSQL local de prueba. No aplicar en Neon/producción.
-- Nunca borrar ni reiniciar generaciones: un token antiguo podría volver a ser válido.
CREATE TABLE IF NOT EXISTS public.baileys_tenant_fence (
  tenant_id integer PRIMARY KEY REFERENCES public.clientes(id) ON DELETE RESTRICT,
  generation bigint NOT NULL CHECK (generation > 0)
);
-- Identidad local de esta instalación. Un clon/restauración la copia: no prueba
-- por sí sola identidad de proyecto ni sustituye el preflight independiente.
CREATE TABLE IF NOT EXISTS public.baileys_tenant_fence_identity (
  singleton boolean PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  instance_id uuid NOT NULL DEFAULT gen_random_uuid()
);
INSERT INTO public.baileys_tenant_fence_identity(singleton) VALUES(TRUE) ON CONFLICT DO NOTHING;
REVOKE ALL ON TABLE public.baileys_tenant_fence, public.baileys_tenant_fence_identity FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
   REVOKE ALL ON TABLE public.baileys_tenant_fence, public.baileys_tenant_fence_identity FROM authenticated;
 END IF;
END $$;
