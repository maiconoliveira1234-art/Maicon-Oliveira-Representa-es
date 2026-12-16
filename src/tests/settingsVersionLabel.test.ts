import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Configurações mostra a versão atual no mesmo formato de "Sincronizado · Última vez às...".
const layout = readFileSync('src/components/Layout.tsx', 'utf8');
assert.match(layout, /import \{ APP_VERSION \} from '\.\.\/constants';/);
assert.match(layout, /const versionDetail = `Versão \$\{APP_VERSION\}`;/);
assert.match(layout, /label="Configurações" detail=\{versionDetail\}/);
// Segunda linha igual à do status de sincronização (11px, cinza).
assert.match(layout, /\{detail && <span className="block truncate text-\[11px\] font-normal text-neutral-500">\{detail\}<\/span>\}/);
// Menu "Mais opções" do celular também traz a versão sob Config.
assert.match(layout, /label: 'Config\.', detail: `v\$\{APP_VERSION\}`/);

console.log('Versão em Configurações: verificações aprovadas.');
