-- Experimental: no ejecutar en producción sin plan de migración y retención.
CREATE TABLE IF NOT EXISTS public.pedido_asignacion_operaciones_seguras (
 tenant_id INTEGER NOT NULL REFERENCES public.clientes(id) ON DELETE RESTRICT,
 usuario_id INTEGER NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 operacion_id UUID NOT NULL,
 contenido_hash CHAR(64) NOT NULL,
 resultado JSONB,
 creado_en TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,usuario_id,operacion_id)
);
REVOKE ALL ON public.pedido_asignacion_operaciones_seguras FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
  REVOKE ALL ON public.pedido_asignacion_operaciones_seguras FROM authenticated;
 END IF;
END $$;
