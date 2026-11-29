/** Primitiva experimental, aún no integrada a heartbeat ni sincronización offline. */
export async function sondearSesionApi({ apiUrl, token, tokenActual, fetchFn=globalThis.fetch, timeoutMs=10000 }) {
    if (typeof apiUrl !== 'function' || typeof fetchFn !== 'function' || typeof tokenActual !== 'function' ||
        typeof token !== 'string' || !token || !Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000)
        return 'no_disponible';
    const mismoToken = () => { try { return tokenActual() === token; } catch (_) { return false; } };
    if (!mismoToken()) return 'contexto_cambiado';
    const controller = new AbortController();
    let timer;
    try {
        const response = await Promise.race([
            fetchFn(apiUrl('/api/sesion/estado'), {
                method: 'GET', headers: { Authorization: `Bearer ${token}` },
                cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
            }),
            new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')); }, timeoutMs); }),
        ]);
        if (!mismoToken()) return 'contexto_cambiado';
        if (response.status === 401 || response.status === 403) return 'sesion_rechazada';
        if (response.status !== 200) return 'no_disponible';
        const data = await Promise.race([
            response.json(),
            new Promise((_, reject) => { if (controller.signal.aborted) reject(new Error('timeout')); else controller.signal.addEventListener('abort', () => reject(new Error('timeout')), {once:true}); }),
        ]);
        if (!mismoToken()) return 'contexto_cambiado';
        return data?.ok === true ? 'ok' : 'no_disponible';
    } catch (_) {
        return !mismoToken() ? 'contexto_cambiado' : 'no_disponible';
    } finally {
        clearTimeout(timer);
    }
}
