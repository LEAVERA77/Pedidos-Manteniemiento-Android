-- Propuesta experimental para staging descartable; NO ejecutar en producción.
-- Requiere PostgreSQL 13+, extensión no requerida. El fallo ante nombres existentes
-- es intencional: no adoptar objetos previos que no hayan sido auditados.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.pedidos ADD COLUMN version_control_segura uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid();
CREATE FUNCTION public.pedidos_version_control_segura_fn() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.version_control_segura := pg_catalog.gen_random_uuid();
  RETURN NEW;
END $$;
CREATE TRIGGER pedidos_version_control_segura_trg BEFORE INSERT OR UPDATE ON public.pedidos
FOR EACH ROW EXECUTE FUNCTION public.pedidos_version_control_segura_fn();
ALTER TABLE public.pedidos ENABLE ALWAYS TRIGGER pedidos_version_control_segura_trg;
COMMIT;
