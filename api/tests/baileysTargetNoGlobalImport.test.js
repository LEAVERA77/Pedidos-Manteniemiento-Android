import {it,expect} from 'vitest';
import {execFileSync} from 'node:child_process';
it('importa resolver aislado sin variables ni mock del pool global',()=>{
 const env={...process.env};delete env.DB_CONNECTION;delete env.DATABASE_URL;
 const out=execFileSync(process.execPath,['--input-type=module','-e',"await import('./staging/baileysTargetScoped.js');console.log('IMPORT_OK')"],{cwd:new URL('..',import.meta.url),env,encoding:'utf8',timeout:10000});
 expect(out.trim()).toBe('IMPORT_OK');
});
