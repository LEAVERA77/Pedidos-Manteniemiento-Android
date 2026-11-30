-- Experimental. Solo tras revisión de esquema y ensayo de bloqueo/rollback. No ejecutada en producción.
-- fecha_inicio registra la hora del servidor al procesar; no el instante real sin red.
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='public.pedidos'::regclass
   AND attname='fecha_inicio' AND atttypid='timestamptz'::regtype AND NOT attisdropped) THEN
  RAISE EXCEPTION 'pedidos.fecha_inicio debe existir y ser timestamptz';
 END IF;
END $$;
ALTER TABLE public.pedidos ADD COLUMN IF NOT EXISTS fecha_inicio_offline_dispositivo timestamptz;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='public.pedidos'::regclass
   AND attname='fecha_inicio_offline_dispositivo' AND atttypid='timestamptz'::regtype AND NOT attisdropped) THEN
  RAISE EXCEPTION 'fecha_inicio_offline_dispositivo debe ser timestamptz';
 END IF;
END $$;
COMMENT ON COLUMN public.pedidos.fecha_inicio_offline_dispositivo IS 'Hora declarada por el dispositivo para inicio offline; no verificada.';
