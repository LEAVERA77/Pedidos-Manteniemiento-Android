/** Caché experimental: nunca usa SQL ni aplica una respuesta de otra sesión. */
export function crearDirectorioUsuariosApi({ contexto, asegurarToken, solicitar, aplicar, vaciar, normalizarRol }) {
    let clave = null;
    let revision = 0;
    let peticion = 0;
    function obtener() {
        const c = contexto();
        return { usuario: String(c?.usuario || ''), tenant: String(c?.tenant || ''), token: c?.token || '' };
    }
    function misma(a, b) {
        return !!a && a.usuario === b.usuario && a.tenant === b.tenant && a.token === b.token;
    }
    function sincronizar() {
        const actual = obtener();
        if (!misma(clave, actual)) {
            clave = actual;
            revision++;
            vaciar();
        }
        return actual;
    }
    function invalidar() {
        clave = null;
        revision++;
        vaciar();
    }
    async function refrescar() {
        sincronizar();
        await asegurarToken();
        const inicial = sincronizar();
        if (!inicial.usuario || !inicial.tenant || !inicial.token) throw new Error('Sesión API no disponible');
        const rev = revision;
        const seq = ++peticion;
        let rows;
        try {
            rows = await solicitar(inicial.token);
        } catch (error) {
            sincronizar();
            if (rev === revision && seq === peticion) invalidar();
            throw error;
        }
        sincronizar();
        if (rev !== revision || seq !== peticion || !misma(inicial, obtener())) return false;
        if (!Array.isArray(rows)) { invalidar(); throw new Error('Directorio inválido'); }
        aplicar(rows.map(row => ({ ...row, rol: normalizarRol(row.rol) })));
        return true;
    }
    return { sincronizar, invalidar, refrescar };
}
